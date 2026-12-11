// Animation Master - Photoshop side (ExtendScript, ES3).
//
// Data model, kept entirely in ordinary layers so it saves and undoes with the PSD:
//   group "[anim] Name"   a track that holds its last drawing
//   group "[loop] Name"   a track that repeats
//   direct children       drawings, bottom layer = first drawing
//   suffix " x3"          how many frames the drawing is held (default 1)
//   group "[onion]"       temporary onion-skin copies, never exported
//
// The panel calls AM.call("command", {args}) and gets a JSON string back.

var AM = (function () {
    var TRACK = /^\[(anim|loop)\]\s*/;
    var ONION = "[onion]";
    var XMP_NS = "http://ns.animationmaster.local/1.0/";
    var OPT_SESSION = "AnimationMaster.session";
    var OPT_PREFS = "AnimationMaster.prefs";
    var NONE = DialogModes.NO;

    function s(x) { return stringIDToTypeID(x); }
    function c(x) { return charIDToTypeID(x); }

    // ---------------------------------------------------------------- JSON

    function quote(str) {
        var out = '"', i, ch, code;
        for (i = 0; i < str.length; i++) {
            ch = str.charAt(i);
            code = str.charCodeAt(i);
            if (ch === '"' || ch === "\\") out += "\\" + ch;
            else if (code < 32 || code > 126) out += "\\u" + ("0000" + code.toString(16)).slice(-4);
            else out += ch;
        }
        return out + '"';
    }

    function toJSON(v) {
        var parts = [], i, k;
        if (v === null || v === undefined) return "null";
        if (typeof v === "string") return quote(v);
        if (typeof v === "number") return isFinite(v) ? String(v) : "null";
        if (typeof v === "boolean") return String(v);
        if (v instanceof Array) {
            for (i = 0; i < v.length; i++) parts.push(toJSON(v[i]));
            return "[" + parts.join(",") + "]";
        }
        for (k in v) if (v.hasOwnProperty(k)) parts.push(quote(k) + ":" + toJSON(v[k]));
        return "{" + parts.join(",") + "}";
    }

    // ------------------------------------------------- remembered settings

    function readOption(store, key, fallback) {
        try {
            var d = app.getCustomOptions(store);
            return d.hasKey(s(key)) ? d.getDouble(s(key)) : fallback;
        } catch (e) { return fallback; }
    }

    function writeOption(store, key, value) {
        var d;
        try { d = app.getCustomOptions(store); } catch (e) { d = new ActionDescriptor(); }
        d.putDouble(s(key), value);
        app.putCustomOptions(store, d, store === OPT_PREFS);
    }

    function onionPrefs() {
        return {
            on: readOption(OPT_PREFS, "onionOn", 0) === 1,
            before: readOption(OPT_PREFS, "onionBefore", 1),
            after: readOption(OPT_PREFS, "onionAfter", 1),
            opacity: readOption(OPT_PREFS, "onionOpacity", 40)
        };
    }

    function loadXMP() {
        if (ExternalObject.AdobeXMPScript === undefined) {
            ExternalObject.AdobeXMPScript = new ExternalObject("lib:AdobeXMPScript");
        }
        XMPMeta.registerNamespace(XMP_NS, "animmaster");
    }

    function getFps(docId) {
        var fps = readOption(OPT_SESSION, "fps" + docId, 0);
        if (fps > 0) return fps;
        fps = 12;
        try {
            loadXMP();
            var p = new XMPMeta(app.activeDocument.xmpMetadata.rawData).getProperty(XMP_NS, "fps");
            if (p && Number(p.value) > 0) fps = Number(p.value);
        } catch (e) { /* no stored value yet */ }
        writeOption(OPT_SESSION, "fps" + docId, fps);
        return fps;
    }

    // ------------------------------------------------------ reading layers

    function docProp(name) {
        var r = new ActionReference();
        r.putProperty(c("Prpr"), s(name));
        r.putEnumerated(c("Dcmn"), c("Ordn"), c("Trgt"));
        return executeActionGet(r);
    }

    // Photoshop reports document size in 1/72 inch, whatever the ruler units are.
    function docPixels(name) {
        return Math.round(docProp(name).getUnitDoubleValue(s(name)) * docProp("resolution").getUnitDoubleValue(s("resolution")) / 72);
    }

    function layerProp(index, name) {
        var r = new ActionReference();
        r.putProperty(c("Prpr"), s(name));
        r.putIndex(c("Lyr "), index);
        return executeActionGet(r);
    }

    function activeLayerId() {
        try {
            var r = new ActionReference();
            r.putProperty(c("Prpr"), s("layerID"));
            r.putEnumerated(c("Lyr "), c("Ordn"), c("Trgt"));
            return executeActionGet(r).getInteger(s("layerID"));
        } catch (e) { return 0; }
    }

    // Whole layer tree as plain objects; children run top to bottom.
    function readTree() {
        var count = docProp("numberOfLayers").getInteger(s("numberOfLayers"));
        var first = docProp("hasBackgroundLayer").getBoolean(s("hasBackgroundLayer")) ? 0 : 1;
        var root = { id: 0, children: [], parent: null }, at = root, i, kind, node;
        for (i = count; i >= first; i--) {
            kind = typeIDToStringID(layerProp(i, "layerSection").getEnumerationValue(s("layerSection")));
            if (kind === "layerSectionEnd") { at = at.parent; continue; }
            node = {
                id: layerProp(i, "layerID").getInteger(s("layerID")),
                name: layerProp(i, "name").getString(s("name")),
                visible: layerProp(i, "visible").getBoolean(s("visible")),
                group: kind === "layerSectionStart",
                children: [],
                parent: at
            };
            at.children.push(node);
            if (node.group) at = node;
        }
        return root;
    }

    function parseHold(name) {
        var m = /^(.*?)\s+x(\d+)$/.exec(name);
        return m ? { label: m[1], hold: Math.max(1, Number(m[2])) } : { label: name, hold: 1 };
    }

    function contains(node, id) {
        if (node.id === id) return true;
        for (var i = 0; i < node.children.length; i++) if (contains(node.children[i], id)) return true;
        return false;
    }

    function read() {
        if (!app.documents.length) return { doc: null, tracks: [], length: 0, t: 0, onion: onionPrefs() };
        var doc = app.activeDocument;
        var st = {
            doc: { id: doc.id, name: doc.name, w: docPixels("width"), h: docPixels("height") },
            fps: getFps(doc.id), tracks: [], length: 0, t: 0,
            activeTrack: 0, activeDrawing: 0, onion: onionPrefs()
        };
        var tree = readTree(), active = activeLayerId(), onionIds = [];

        function visit(node) {
            var i, j, n, m, track, p;
            for (i = 0; i < node.children.length; i++) {
                n = node.children[i];
                if (!n.group) continue;
                if (n.name === ONION) { onionIds.push(n.id); continue; }
                m = TRACK.exec(n.name);
                if (!m) { visit(n); continue; }
                track = {
                    id: n.id, name: n.name.replace(TRACK, ""), loop: m[1] === "loop",
                    visible: n.visible, drawings: [], length: 0
                };
                if (n.id === active) st.activeTrack = n.id;
                for (j = n.children.length - 1; j >= 0; j--) {
                    p = parseHold(n.children[j].name);
                    track.drawings.push({
                        id: n.children[j].id, name: p.label, hold: p.hold,
                        start: track.length, visible: n.children[j].visible, group: n.children[j].group
                    });
                    track.length += p.hold;
                    if (contains(n.children[j], active)) {
                        st.activeTrack = n.id;
                        st.activeDrawing = n.children[j].id;
                    }
                }
                st.tracks.push(track);
                if (track.length > st.length) st.length = track.length;
            }
        }
        visit(tree);

        if (!st.activeTrack) {
            var remembered = readOption(OPT_SESSION, "track" + doc.id, 0);
            if (findTrack(st, remembered)) st.activeTrack = remembered;
            else if (st.tracks.length) st.activeTrack = st.tracks[0].id;
        }
        st.t = clamp(readOption(OPT_SESSION, "t" + doc.id, 0), 0, Math.max(0, st.length - 1));
        // Kept out of the JSON by publicState().
        st.tree = tree;
        st.onionIds = onionIds;
        return st;
    }

    function publicState(st) {
        var out = {}, k;
        for (k in st) if (st.hasOwnProperty(k) && k !== "tree" && k !== "onionIds") out[k] = st[k];
        return out;
    }

    // ------------------------------------------------------------- lookups

    function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

    function findTrack(st, id) {
        for (var i = 0; i < st.tracks.length; i++) if (st.tracks[i].id === id) return st.tracks[i];
        return null;
    }

    function findDrawing(st, id) {
        for (var i = 0; i < st.tracks.length; i++) {
            var list = st.tracks[i].drawings;
            for (var j = 0; j < list.length; j++) {
                if (list[j].id === id) return { track: st.tracks[i], index: j, drawing: list[j] };
            }
        }
        return null;
    }

    function findNode(node, id) {
        if (node.id === id) return node;
        for (var i = 0; i < node.children.length; i++) {
            var hit = findNode(node.children[i], id);
            if (hit) return hit;
        }
        return null;
    }

    // Index of the drawing a track shows at frame t, or -1 for an empty track.
    function indexAt(track, t) {
        if (!track.drawings.length) return -1;
        if (track.loop) t = t % track.length;
        for (var i = 0; i < track.drawings.length; i++) {
            if (t < track.drawings[i].start + track.drawings[i].hold) return i;
        }
        return track.drawings.length - 1;
    }

    function needDoc() {
        if (!app.documents.length) throw new Error("Open or create a document first.");
        return app.activeDocument;
    }

    function needTrack(st) {
        var t = findTrack(st, st.activeTrack);
        if (!t) throw new Error("Add a track first.");
        return t;
    }

    function needCurrent(st) {
        var track = needTrack(st), i = indexAt(track, st.t);
        if (i < 0) throw new Error("This track has no drawings yet.");
        return { track: track, index: i, drawing: track.drawings[i] };
    }

    // ------------------------------------------------------ layer commands

    function selectLayer(id) {
        var d = new ActionDescriptor(), r = new ActionReference();
        r.putIdentifier(c("Lyr "), id);
        d.putReference(c("null"), r);
        d.putBoolean(c("MkVs"), false);
        executeAction(c("slct"), d, NONE);
    }

    function layerById(id) {
        selectLayer(id);
        return app.activeDocument.activeLayer;
    }

    function setVisible(ids, on) {
        if (!ids.length) return;
        var d = new ActionDescriptor(), list = new ActionList(), i, r;
        for (i = 0; i < ids.length; i++) {
            r = new ActionReference();
            r.putIdentifier(c("Lyr "), ids[i]);
            list.putReference(r);
        }
        d.putList(c("null"), list);
        executeAction(c(on ? "Shw " : "Hd  "), d, NONE);
    }

    // Leaves the renamed layer selected: Photoshop always renames the selected
    // layer, even when the reference names another one by id.
    function renameLayer(id, name) {
        selectLayer(id);
        var d = new ActionDescriptor(), r = new ActionReference(), to = new ActionDescriptor();
        r.putEnumerated(c("Lyr "), c("Ordn"), c("Trgt"));
        d.putReference(c("null"), r);
        to.putString(c("Nm  "), name);
        d.putObject(c("T   "), c("Lyr "), to);
        executeAction(c("setd"), d, NONE);
    }

    function layerRefs(ids) {
        var r = new ActionReference();
        for (var i = 0; i < ids.length; i++) r.putIdentifier(c("Lyr "), ids[i]);
        return r;
    }

    function deleteLayers(ids) {
        if (!ids.length) return;
        var d = new ActionDescriptor();
        d.putReference(c("null"), layerRefs(ids));
        executeAction(c("Dlt "), d, NONE);
    }

    function renameTrack(id, name) {
        var active = activeLayerId();
        renameLayer(id, name);
        if (active) selectLayer(active);
    }

    function drawingName(label, hold) { return label + " x" + hold; }

    function nextLabel(track) {
        var max = 0, i, m;
        for (i = 0; i < track.drawings.length; i++) {
            m = /(\d+)\s*$/.exec(track.drawings[i].name);
            if (m) max = Math.max(max, Number(m[1]));
        }
        return Math.max(max, track.drawings.length) + 1;
    }

    function showFrame(st, t) {
        var show = [], hide = [], i, j, at, d;
        for (i = 0; i < st.tracks.length; i++) {
            at = indexAt(st.tracks[i], t);
            for (j = 0; j < st.tracks[i].drawings.length; j++) {
                d = st.tracks[i].drawings[j];
                if (j === at && !d.visible) { show.push(d.id); d.visible = true; }
                if (j !== at && d.visible) { hide.push(d.id); d.visible = false; }
            }
        }
        setVisible(hide, false);
        setVisible(show, true);
    }

    // ---------------------------------------------------------- onion skin

    // Photoshop refreshes its panels after every layer command (50-100 ms each), so
    // this works on several layers per command wherever it can.

    function clearOnion(st) {
        deleteLayers(st.onionIds);
        st.onionIds = [];
    }

    function duplicateLayers(ids) {
        var d = new ActionDescriptor(), made, out = [], i;
        d.putReference(c("null"), layerRefs(ids));
        d.putInteger(c("Vrsn"), 5);
        made = executeAction(c("Dplc"), d, NONE).getList(c("Idnt"));
        for (i = 0; i < made.count; i++) out.push(made.getInteger(i));
        return out;
    }

    function groupSelected(name) {
        var d = new ActionDescriptor(), r = new ActionReference(), from = new ActionReference(), using = new ActionDescriptor();
        r.putClass(s("layerSection"));
        d.putReference(c("null"), r);
        from.putEnumerated(c("Lyr "), c("Ordn"), c("Trgt"));
        d.putReference(c("From"), from);
        using.putString(c("Nm  "), name);
        d.putObject(c("Usng"), s("layerSection"), using);
        executeAction(c("Mk  "), d, NONE);
    }

    function ghostStyle(id, opacity, color) {
        var d = new ActionDescriptor(), to = new ActionDescriptor();
        var fx = new ActionDescriptor(), fill = new ActionDescriptor(), rgb = new ActionDescriptor();
        d.putReference(c("null"), layerRefs([id]));
        fill.putBoolean(c("enab"), true);
        fill.putEnumerated(c("Md  "), c("BlnM"), c("Nrml"));
        fill.putUnitDouble(c("Opct"), c("#Prc"), 75);
        rgb.putDouble(c("Rd  "), color[0]);
        rgb.putDouble(c("Grn "), color[1]);
        rgb.putDouble(c("Bl  "), color[2]);
        fill.putObject(c("Clr "), c("RGBC"), rgb);
        fx.putObject(c("SoFi"), c("SoFi"), fill);
        to.putUnitDouble(c("Opct"), c("#Prc"), opacity);
        to.putObject(s("layerEffects"), s("layerEffects"), fx);
        d.putObject(c("T   "), c("Lyr "), to);
        executeAction(c("setd"), d, NONE);
    }

    // Locks painting on the selected layer. "Lock all" would also block deleting it.
    function lockPixels() {
        var d = new ActionDescriptor(), r = new ActionReference(), lock = new ActionDescriptor();
        r.putEnumerated(c("Lyr "), c("Ordn"), c("Trgt"));
        d.putReference(c("null"), r);
        lock.putBoolean(s("protectComposite"), true);
        d.putObject(s("layerLocking"), s("layerLocking"), lock);
        executeAction(s("applyLocking"), d, NONE);
    }

    function buildOnion(st) {
        var track = findTrack(st, st.activeTrack);
        if (!track || track.drawings.length < 2) return;
        var at = indexAt(track, st.t), n = track.drawings.length, ghosts = [], used = {}, ids = [], k, i, trackLayer;
        used[at] = true;

        function want(offset, distance, color) {
            var index = at + offset;
            if (track.loop) index = ((index % n) + n) % n;
            if (index < 0 || index >= n || used[index]) return;
            used[index] = true;
            ghosts.push({ index: index, distance: distance, color: color });
        }
        for (k = 1; k <= Math.max(st.onion.before, st.onion.after); k++) {
            if (k <= st.onion.before) want(-k, k, [255, 70, 70]);
            if (k <= st.onion.after) want(k, k, [60, 190, 90]);
        }
        if (!ghosts.length) return;

        // Copies come back in layer order, bottom first, so ask in that order.
        ghosts.sort(function (a, b) { return a.index - b.index; });
        for (i = 0; i < ghosts.length; i++) ids.push(track.drawings[ghosts[i].index].id);
        trackLayer = layerById(track.id);
        ids = duplicateLayers(ids);
        groupSelected(ONION);
        app.activeDocument.activeLayer.move(trackLayer, ElementPlacement.PLACEAFTER);
        lockPixels();
        setVisible(ids, true);
        for (i = 0; i < ghosts.length; i++) {
            ghostStyle(ids[i], clamp(st.onion.opacity / ghosts[i].distance, 5, 100), ghosts[i].color);
        }
    }

    // --------------------------------------------------- moving in time

    // Name of the layer being painted on inside a grouped drawing ("line", "colour"),
    // so stepping to another grouped drawing lands on the matching layer.
    function activeInnerName(st) {
        var hit = findDrawing(st, st.activeDrawing), id = activeLayerId(), node;
        if (!hit || !hit.drawing.group || id === hit.drawing.id) return null;
        node = findNode(st.tree, id);
        return node ? node.name : null;
    }

    function selectDrawing(st, drawing, innerName) {
        var node = drawing.group ? findNode(st.tree, drawing.id) : null, pick = drawing.id, i;
        if (node && node.children.length) {
            pick = node.children[0].id;
            for (i = 0; i < node.children.length; i++) {
                if (node.children[i].name === innerName) pick = node.children[i].id;
            }
        }
        selectLayer(pick);
    }

    // Puts the document on frame t: visibility, onion skin, active layer.
    // `quick` leaves the onion skin out so flipping stays responsive; the panel
    // asks for it with the "onion" command once the user pauses.
    function settle(t, trackId, quick) {
        var st = read(), doc = app.activeDocument, track, at;
        var innerName = activeInnerName(st);
        if (trackId && findTrack(st, trackId)) st.activeTrack = trackId;
        trackId = st.activeTrack;
        t = clamp(Math.round(t), 0, Math.max(0, st.length - 1));
        st.t = t;
        writeOption(OPT_SESSION, "t" + doc.id, t);
        writeOption(OPT_SESSION, "track" + doc.id, trackId);
        clearOnion(st);
        if (st.onion.on && !quick) {
            buildOnion(st);
            // Selecting and duplicating layers can disturb visibility, so look again.
            st = read();
            st.activeTrack = trackId;
        }
        showFrame(st, t);
        track = findTrack(st, trackId);
        if (!track) return;
        at = indexAt(track, t);
        if (at >= 0) selectDrawing(st, track.drawings[at], innerName);
        else selectLayer(track.id);
    }

    function settleOn(drawingId) {
        var hit = findDrawing(read(), drawingId);
        settle(hit.drawing.start, hit.track.id);
    }

    // --------------------------------------------------------------- easing

    var EASE = {
        linear: function (x) { return x; },
        easeIn: function (x) { return x * x * x; },
        easeOut: function (x) { return 1 - Math.pow(1 - x, 3); },
        easeInOut: function (x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
        back: function (x) { return 1 + 2.70158 * Math.pow(x - 1, 3) + 1.70158 * Math.pow(x - 1, 2); },
        elastic: function (x) {
            if (x <= 0) return 0;
            if (x >= 1) return 1;
            return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * (2 * Math.PI) / 3) + 1;
        },
        bounce: function (x) {
            var n = 7.5625, d = 2.75;
            if (x < 1 / d) return n * x * x;
            if (x < 2 / d) { x -= 1.5 / d; return n * x * x + 0.75; }
            if (x < 2.5 / d) { x -= 2.25 / d; return n * x * x + 0.9375; }
            x -= 2.625 / d;
            return n * x * x + 0.984375;
        },
        // Leaves and comes back: 0 -> 1 -> 0.
        thereAndBack: function (x) { return Math.sin(x * Math.PI); }
    };

    // ------------------------------------------------------------- commands
    // EDIT commands run as a single undo step. `browse` commands only change
    // visibility and selection unless onion skin is involved, so they then skip
    // the undo step and leave the history to real edits.

    var EDIT = {
        goTo: { label: "Go to Frame", browse: true, run: function (a) { needDoc(); settle(a.t, a.track, a.quick); } },

        step: { label: "Step Drawing", browse: true, run: function (a) {
            needDoc();
            var st = read(), track = needTrack(st), at = indexAt(track, st.t), n = track.drawings.length;
            if (at < 0) return;
            settle(track.drawings[(at + a.by + n) % n].start, track.id, a.quick);
        } },

        onion: { label: "Onion Skin", browse: true, run: function () {
            needDoc();
            var st = read();
            if (st.tracks.length) settle(st.t, st.activeTrack);
        } },

        newTrack: { label: "New Track", run: function (a) {
            var doc = needDoc(), st = read(), above = findTrack(st, st.activeTrack);
            var anchor = above ? layerById(above.id) : null;
            var set = doc.layerSets.add();
            set.name = "[anim] " + (a.name || "Track " + (st.tracks.length + 1));
            if (anchor) set.move(anchor, ElementPlacement.PLACEBEFORE);
            var first = set.artLayers.add();
            first.name = drawingName("1", a.hold || 1);
            doc.activeLayer = set;
            settle(0, activeLayerId());
        } },

        adoptGroup: { label: "Group to Track", run: function () {
            var layer = needDoc().activeLayer;
            if (layer.typename !== "LayerSet") throw new Error("Select a layer group first. Each layer in it becomes a drawing.");
            if (TRACK.test(layer.name)) throw new Error("That group is already a track.");
            if (!layer.layers.length) throw new Error("That group is empty.");
            layer.name = "[anim] " + layer.name;
            settle(0, activeLayerId());
        } },

        renameTrack: { label: "Rename Track", run: function (a) {
            var track = findTrack(read(), a.track);
            if (track && a.name) renameTrack(track.id, (track.loop ? "[loop] " : "[anim] ") + a.name);
        } },

        toggleLoop: { label: "Toggle Track Loop", run: function (a) {
            var track = findTrack(read(), a.track);
            if (track) renameTrack(track.id, (track.loop ? "[anim] " : "[loop] ") + track.name);
        } },

        toggleTrack: { label: "Toggle Track Visibility", run: function (a) {
            var track = findTrack(read(), a.track);
            if (track) setVisible([track.id], !track.visible);
        } },

        newDrawing: { label: "New Drawing", run: function (a) {
            var doc = needDoc(), st = read(), track = needTrack(st), at = indexAt(track, st.t);
            var ref = at >= 0 ? layerById(track.drawings[at].id) : null;
            var layer = layerById(track.id).artLayers.add();
            layer.name = drawingName(String(nextLabel(track)), a.hold || 1);
            if (ref) layer.move(ref, ElementPlacement.PLACEBEFORE);
            doc.activeLayer = layer;
            settleOn(activeLayerId());
        } },

        duplicateDrawing: { label: "Duplicate Drawing", run: function () {
            var doc = needDoc(), st = read(), cur = needCurrent(st);
            var src = layerById(cur.drawing.id);
            var copy = src.duplicate(src, ElementPlacement.PLACEBEFORE);
            doc.activeLayer = copy;
            copy.name = drawingName(String(nextLabel(cur.track)), cur.drawing.hold);
            settleOn(activeLayerId());
        } },

        deleteDrawing: { label: "Delete Drawing", run: function () {
            needDoc();
            var st = read(), cur = needCurrent(st);
            var next = cur.track.drawings[cur.index + 1], prev = cur.track.drawings[cur.index - 1];
            deleteLayers([cur.drawing.id]);
            if (next || prev) settleOn((next || prev).id);
            else settle(0, cur.track.id);
        } },

        moveDrawing: { label: "Move Drawing", run: function (a) {
            needDoc();
            var st = read(), cur = needCurrent(st), other = cur.track.drawings[cur.index + a.by];
            if (!other) return;
            var ref = layerById(other.id), me = layerById(cur.drawing.id);
            me.move(ref, a.by > 0 ? ElementPlacement.PLACEBEFORE : ElementPlacement.PLACEAFTER);
            settleOn(cur.drawing.id);
        } },

        setHold: { label: "Set Hold", run: function (a) {
            needDoc();
            var st = read(), hit = a.drawing ? findDrawing(st, a.drawing) : needCurrent(st);
            if (!hit) return;
            var hold = clamp(Math.round(a.hold !== undefined ? a.hold : hit.drawing.hold + a.by), 1, 999);
            renameLayer(hit.drawing.id, drawingName(hit.drawing.name, hold));
            settleOn(hit.drawing.id);
        } },

        holdAll: { label: "Set Hold for Track", run: function (a) {
            needDoc();
            var st = read(), cur = needCurrent(st), list = cur.track.drawings, i;
            for (i = 0; i < list.length; i++) {
                renameLayer(list[i].id, drawingName(list[i].name, clamp(Math.round(a.hold), 1, 999)));
            }
            settleOn(cur.drawing.id);
        } },

        pingPong: { label: "Ping-Pong", run: function () {
            needDoc();
            var st = read(), cur = needCurrent(st), d = cur.track.drawings, label = nextLabel(cur.track), i, copy;
            if (d.length < 3) throw new Error("Ping-pong needs at least three drawings.");
            var top = layerById(d[d.length - 1].id);
            for (i = d.length - 2; i >= 1; i--) {
                copy = layerById(d[i].id).duplicate(top, ElementPlacement.PLACEBEFORE);
                copy.name = drawingName(String(label++), d[i].hold);
                top = copy;
            }
            settleOn(cur.drawing.id);
        } },

        setOnion: { label: "Onion Skin", run: function (a) {
            if (a.toggle) a.on = !onionPrefs().on;
            if (a.on !== undefined) writeOption(OPT_PREFS, "onionOn", a.on ? 1 : 0);
            if (a.before !== undefined) writeOption(OPT_PREFS, "onionBefore", clamp(Math.round(a.before), 0, 5));
            if (a.after !== undefined) writeOption(OPT_PREFS, "onionAfter", clamp(Math.round(a.after), 0, 5));
            if (a.opacity !== undefined) writeOption(OPT_PREFS, "onionOpacity", clamp(a.opacity, 5, 100));
            if (!app.documents.length) return;
            var st = read();
            if (st.tracks.length) settle(st.t, st.activeTrack);
        } },

        setFps: { label: "Set Frame Rate", run: function (a) {
            var doc = needDoc(), fps = clamp(Math.round(a.fps), 1, 60);
            writeOption(OPT_SESSION, "fps" + doc.id, fps);
            loadXMP();
            var meta = new XMPMeta(doc.xmpMetadata.rawData);
            meta.setProperty(XMP_NS, "fps", String(fps));
            doc.xmpMetadata.rawData = meta.serialize();
        } },

        // Adds a.frames transformed copies after the current drawing. Every copy is
        // made from the original, so quality does not degrade along the move.
        motion: { label: "Generate Motion", run: function (a) {
            var doc = needDoc(), st = read(), cur = needCurrent(st), label = nextLabel(cur.track);
            var ease = EASE[a.ease] || EASE.linear, frames = clamp(Math.round(a.frames), 1, 120), i, k, sx, sy, copy;
            var anchor = a.anchor === "bottom" ? AnchorPosition.BOTTOMCENTER : AnchorPosition.MIDDLECENTER;
            var src = layerById(cur.drawing.id), top = src, b = src.bounds;
            if (b[2].as("px") - b[0].as("px") <= 0) throw new Error("The current drawing is empty. Draw something first.");
            try { doc.selection.deselect(); } catch (e) { /* nothing selected */ }
            for (i = 1; i <= frames; i++) {
                k = ease(i / frames);
                copy = layerById(cur.drawing.id).duplicate(top, ElementPlacement.PLACEBEFORE);
                doc.activeLayer = copy;
                copy.visible = true;
                copy.name = drawingName(String(label++), a.hold || 1);
                sx = Math.max(1, 100 + (a.scaleX - 100) * k);
                sy = Math.max(1, 100 + (a.scaleY - 100) * k);
                if (sx !== 100 || sy !== 100) copy.resize(sx, sy, anchor);
                if (a.rotate) copy.rotate(a.rotate * k, anchor);
                if (a.x || a.y) copy.translate(new UnitValue(a.x * k, "px"), new UnitValue(a.y * k, "px"));
                if (a.opacity !== 100) copy.opacity = clamp(src.opacity * (1 + (a.opacity / 100 - 1) * k), 0, 100);
                top = copy;
            }
            settleOn(cur.drawing.id);
        } }
    };

    // ------------------------------------------------------------ rendering
    // Everything below works on a throwaway duplicate of the document.

    // Consecutive frames that show the same drawings, as {start, frames, key}.
    function runsOf(st) {
        var runs = [], t, i, key;
        for (t = 0; t < st.length; t++) {
            key = [];
            for (i = 0; i < st.tracks.length; i++) key.push(indexAt(st.tracks[i], t));
            key = key.join("_");
            if (runs.length && runs[runs.length - 1].key === key) runs[runs.length - 1].frames++;
            else runs.push({ start: t, frames: 1, key: key });
        }
        return runs;
    }

    function hideBackdrop(st) {
        var ids = [];
        function holdsTrack(node) {
            if (findTrack(st, node.id)) return true;
            for (var i = 0; i < node.children.length; i++) if (holdsTrack(node.children[i])) return true;
            return false;
        }
        function visit(node) {
            for (var i = 0; i < node.children.length; i++) {
                var n = node.children[i];
                if (findTrack(st, n.id)) continue;
                if (holdsTrack(n)) visit(n);
                else if (n.visible) ids.push(n.id);
            }
        }
        visit(st.tree);
        setVisible(ids, false);
    }

    // Calls body(workDoc, state, runs) with a scaled duplicate active, then discards it.
    function withWorkCopy(opts, body) {
        var doc = needDoc();
        if (!read().length) throw new Error("There is nothing to render yet. Add a track and some drawings.");
        var fps = getFps(doc.id);
        var work = doc.duplicate("Animation Master render", false), result;
        try {
            app.activeDocument = work;
            try { work.selection.deselect(); } catch (e) { /* nothing selected */ }
            if (work.mode !== DocumentMode.RGB) work.changeMode(ChangeMode.RGB);
            if (work.bitsPerChannel !== BitsPerChannelType.EIGHT) work.bitsPerChannel = BitsPerChannelType.EIGHT;
            var st = read();
            st.fps = fps;
            clearOnion(st);
            st = read();
            st.fps = fps;
            var w = work.width.as("px"), h = work.height.as("px"), k = (opts.scale || 100) / 100;
            if (opts.maxSize) k = Math.min(1, opts.maxSize / Math.max(w, h));
            if (k !== 1) {
                work.resizeImage(new UnitValue(Math.max(1, Math.round(w * k)), "px"),
                    new UnitValue(Math.max(1, Math.round(h * k)), "px"), null, ResampleMethod.BICUBIC);
            }
            if (opts.backdrop === false) hideBackdrop(st);
            result = body(work, st, runsOf(st));
        } finally {
            app.activeDocument = work;
            work.close(SaveOptions.DONOTSAVECHANGES);
            app.activeDocument = doc;
        }
        return result;
    }

    function savePNG(doc, file) {
        var o = new PNGSaveOptions();
        o.compression = 1;
        o.interlaced = false;
        doc.saveAs(file, o, true, Extension.LOWERCASE);
    }

    function stampVisible() {
        var d = new ActionDescriptor();
        d.putBoolean(c("Dplc"), true);
        executeAction(s("mergeVisible"), d, NONE);
    }

    // Replaces every layer of the active work copy with one flattened layer per
    // entry of `frames` ({start}), first frame at the bottom. Returns their ids.
    function flattenFrames(work, st, frames, white) {
        var old = [], ids = [], i, spare, spareId, back, fill;
        for (i = 0; i < st.tree.children.length; i++) old.push(st.tree.children[i].id);
        if (white) {
            back = work.artLayers.add();
            fill = new SolidColor();
            fill.rgb.red = fill.rgb.green = fill.rgb.blue = 255;
            work.selection.selectAll();
            work.selection.fill(fill);
            work.selection.deselect();
            old.push(activeLayerId());
            if (work.layers[work.layers.length - 1].isBackgroundLayer) back.move(work.layers[work.layers.length - 1], ElementPlacement.PLACEBEFORE);
            else back.move(work.layers[work.layers.length - 1], ElementPlacement.PLACEAFTER);
        }
        spare = work.artLayers.add();
        spare.move(work.layers[0], ElementPlacement.PLACEBEFORE);
        work.activeLayer = spare;
        spareId = activeLayerId();
        // Stamping fills (and uses up) the selected empty layer, and the result
        // lands on top of the earlier ones.
        for (i = 0; i < frames.length; i++) {
            showFrame(st, frames[i].start);
            selectLayer(spareId);
            work.artLayers.add();
            try { stampVisible(); } catch (e) { /* blank frame: keep the empty layer */ }
            ids.push(activeLayerId());
            setVisible([ids[i]], false);
        }
        old.push(spareId);
        deleteLayers(old);
        // Animation frames are taken in stack order, so a surprise here would
        // silently scramble the result.
        var stack = readTree().children;
        for (i = 0; i < Math.max(ids.length, stack.length); i++) {
            if (stack.length !== ids.length || stack[stack.length - 1 - i].id !== ids[i]) {
                throw new Error("Rendering failed: the frames came out in the wrong order.");
            }
        }
        return ids;
    }

    function pad(n) { return ("0000" + n).slice(-Math.max(4, String(n).length)); }

    function baseName(doc) { return doc.name.replace(/\.[^.]+$/, "").replace(/[\\\/:*?"<>|]/g, "_"); }

    function chooseFile(a, ext, title) {
        if (a.path) return new File(a.path);
        var start = new File(Folder.desktop + "/" + encodeURIComponent(baseName(needDoc())) + "." + ext);
        var f = start.saveDlg(title, ext.toUpperCase() + ":*." + ext);
        if (f && !new RegExp("\\." + ext + "$", "i").test(f.name)) f = new File(f.fsName + "." + ext);
        return f;
    }

    // Turns the work copy into a frame animation, then calls body(workDoc, state, runs).
    function withFrameAnimation(a, body) {
        withWorkCopy(a, function (work, st, runs) {
            var d, r, to, i, ids = flattenFrames(work, st, runs, false);
            // The first frame must be visible for "make frames from layers".
            setVisible(ids, true);

            d = new ActionDescriptor(); r = new ActionReference();
            r.putClass(s("animationClass"));
            d.putReference(c("null"), r);
            executeAction(s("makeFrameAnimation"), d, NONE);
            if (runs.length > 1) executeAction(s("animationFramesFromLayers"), new ActionDescriptor(), NONE);

            // Delays are whole hundredths of a second; rounding the running total
            // instead of each frame keeps long clips in time.
            var done = 0, shown = 0, until;
            for (i = 0; i < runs.length; i++) {
                d = new ActionDescriptor(); r = new ActionReference();
                r.putIndex(s("animationFrameClass"), i + 1);
                d.putReference(c("null"), r);
                executeAction(c("slct"), d, NONE);
                shown += runs[i].frames;
                until = Math.round(shown * 100 / st.fps);
                d = new ActionDescriptor(); r = new ActionReference(); to = new ActionDescriptor();
                r.putEnumerated(s("animationFrameClass"), c("Ordn"), c("Trgt"));
                d.putReference(c("null"), r);
                to.putDouble(s("animationFrameDelay"), Math.max(1, until - done) / 100);
                d.putObject(c("T   "), s("animationFrameClass"), to);
                executeAction(c("setd"), d, NONE);
                done = until;
            }
            d = new ActionDescriptor(); r = new ActionReference(); to = new ActionDescriptor();
            r.putEnumerated(s("animationClass"), c("Ordn"), c("Trgt"));
            d.putReference(c("null"), r);
            to.putEnumerated(s("animationLoopEnum"), s("animationLoopType"), s("animationLoopForever"));
            d.putObject(c("T   "), s("animationClass"), to);
            executeAction(c("setd"), d, NONE);
            body(work, st, runs);
        });
    }

    // Gives the active document a video timeline running at `fps`.
    function makeTimeline(fps) {
        var d = new ActionDescriptor(), r = new ActionReference();
        executeAction(s("makeTimeline"), new ActionDescriptor(), NONE);
        r.putProperty(c("Prpr"), s("documentTimelineSettings"));
        r.putClass(s("timeline"));
        d.putReference(c("null"), r);
        d.putDouble(s("frameRate"), fps);
        executeAction(c("setd"), d, NONE);
    }

    // Shifts the selected layer's in or out point by a number of video frames.
    function trimLayer(command, frames, fps) {
        if (!frames) return;
        var d = new ActionDescriptor(), time = new ActionDescriptor(), sign = frames < 0 ? -1 : 1, n = Math.abs(frames);
        time.putInteger(s("seconds"), sign * Math.floor(n / fps));
        time.putInteger(s("frame"), sign * (n % fps));
        time.putDouble(s("frameRate"), fps);
        d.putObject(s("timeOffset"), s("timecode"), time);
        executeAction(s(command), d, NONE);
    }

    function writeText(file, text) {
        file.encoding = "UTF-8";
        if (!file.open("w")) throw new Error("Could not write " + file.fsName);
        file.write(text);
        file.close();
    }

    // Identifies the current picture content, so an unchanged preview is not rendered twice.
    function contentStamp(st) {
        var r = new ActionReference(), parts = [st.doc.id], i, j, t;
        r.putProperty(c("Prpr"), s("ID"));
        r.putEnumerated(c("HstS"), c("Ordn"), c("Trgt"));
        try { parts.push(executeActionGet(r).getInteger(s("ID"))); } catch (e) { parts.push(Math.random()); }
        for (i = 0; i < st.tracks.length; i++) {
            t = st.tracks[i];
            parts.push(t.id, t.loop, t.visible);
            for (j = 0; j < t.drawings.length; j++) parts.push(t.drawings[j].id + "x" + t.drawings[j].hold);
        }
        return parts.join(",");
    }

    function removeFolder(folder) {
        var files = folder.getFiles(), i;
        for (i = 0; i < files.length; i++) if (files[i] instanceof File) files[i].remove();
        folder.remove();
    }

    // OUTPUT commands return their own result and leave the user's document alone.
    var OUTPUT = {
        state: function () { return null; },

        preview: function (a) {
            needDoc();
            var stampNow = contentStamp(read()), i;
            if (a.stamp === stampNow) return { cached: true, stamp: stampNow };
            var root = new Folder(Folder.temp + "/AnimationMaster");
            if (!root.exists) root.create();
            var old = root.getFiles("preview_*");
            for (i = 0; i < old.length; i++) if (old[i] instanceof Folder) removeFolder(old[i]);
            var dir = new Folder(root + "/preview_" + new Date().getTime());
            dir.create();
            return withWorkCopy({ maxSize: a.size || 480 }, function (work, st, runs) {
                var files = {}, frames = [], n = 0, k, f;
                for (i = 0; i < runs.length; i++) {
                    if (!files[runs[i].key]) {
                        f = new File(dir + "/" + (++n) + ".png");
                        showFrame(st, runs[i].start);
                        savePNG(work, f);
                        files[runs[i].key] = f.fsName;
                    }
                    for (k = 0; k < runs[i].frames; k++) frames.push(files[runs[i].key]);
                }
                return { stamp: stampNow, frames: frames };
            });
        },

        exportPNG: function (a) {
            var name = baseName(needDoc());
            var dir = a.path ? new Folder(a.path) : Folder.selectDialog("Choose a folder for the PNG sequence");
            if (!dir) return { cancelled: true };
            if (!dir.exists) dir.create();
            var count = 0;
            function nextFile() { return new File(dir + "/" + encodeURIComponent(name + "_" + pad(++count)) + ".png"); }
            withWorkCopy(a, function (work, st, runs) {
                var i, k, f;
                for (i = 0; i < runs.length; i++) {
                    showFrame(st, runs[i].start);
                    f = nextFile();
                    savePNG(work, f);
                    if (a.unique) continue;
                    for (k = 1; k < runs[i].frames; k++) {
                        if (!f.copy(nextFile())) throw new Error("Could not write to " + dir.fsName);
                    }
                }
            });
            return { path: dir.fsName, count: count };
        },

        exportSheet: function (a) {
            var file = chooseFile(a, "png", "Save sprite sheet");
            if (!file) return { cancelled: true };
            return withWorkCopy(a, function (work, st, runs) {
                var w = work.width.as("px"), h = work.height.as("px"), cells = [], frames = [], i, k, x, y;
                for (i = 0; i < runs.length; i++) {
                    if (a.unique) cells.push({ start: runs[i].start, frames: runs[i].frames });
                    else for (k = 0; k < runs[i].frames; k++) cells.push({ start: runs[i].start, frames: 1 });
                }
                var cols = a.columns > 0 ? Math.min(a.columns, cells.length) : Math.ceil(Math.sqrt(cells.length));
                var rows = Math.ceil(cells.length / cols);
                if (cols * w > 30000 || rows * h > 30000) {
                    throw new Error("The sheet would be " + cols * w + " x " + rows * h + " px. Lower the scale or change the columns.");
                }
                var ids = flattenFrames(work, st, cells, false), layer, b;
                work.resizeCanvas(new UnitValue(cols * w, "px"), new UnitValue(rows * h, "px"), AnchorPosition.TOPLEFT);
                setVisible(ids, true); // hidden layers cannot be moved
                for (i = 0; i < cells.length; i++) {
                    x = (i % cols) * w;
                    y = Math.floor(i / cols) * h;
                    if (x || y) {
                        layer = layerById(ids[i]);
                        b = layer.bounds;
                        if (b[2].as("px") > b[0].as("px")) layer.translate(new UnitValue(x, "px"), new UnitValue(y, "px"));
                    }
                    frames.push({ x: x, y: y, w: w, h: h, duration: cells[i].frames / st.fps });
                }
                savePNG(work, file);
                writeText(new File(file.fsName.replace(/\.png$/i, "") + ".json"), toJSON({
                    image: decodeURIComponent(file.name), fps: st.fps, frameWidth: w, frameHeight: h,
                    columns: cols, rows: rows, frames: frames
                }));
                return { path: file.fsName, count: cells.length, columns: cols, rows: rows };
            });
        },

        exportGIF: function (a) {
            var file = chooseFile(a, "gif", "Save animated GIF");
            if (!file) return { cancelled: true };
            // Save for Web alters long or non-ASCII names, so write to temp and copy.
            var temp = new File(Folder.temp + "/animation_master.gif"), count = 0;
            withFrameAnimation(a, function (movie, st, runs) {
                var o = new ExportOptionsSaveForWeb();
                o.format = SaveDocumentType.COMPUSERVEGIF;
                o.colors = 256;
                o.transparency = true;
                o.dither = Dither.DIFFUSION;
                o.ditherAmount = 80;
                movie.exportDocument(temp, ExportType.SAVEFORWEB, o);
                count = runs.length;
            });
            if (file.exists) file.remove();
            if (!temp.copy(file)) throw new Error("Could not write " + file.fsName);
            temp.remove();
            return { path: file.fsName, count: count };
        },

        exportMP4: function (a) {
            var file = chooseFile(a, "mp4", "Save video");
            if (!file) return { cancelled: true };
            var count = 0;
            if (file.exists) file.remove();
            withWorkCopy(a, function (work, st, runs) {
                var d = new ActionDescriptor(), v = new ActionDescriptor(), i, at = 0, end, ids;
                var w = work.width.as("px"), h = work.height.as("px");
                // H.264 needs even dimensions.
                if (w % 2 || h % 2) {
                    work.resizeCanvas(new UnitValue(w + w % 2, "px"), new UnitValue(h + h % 2, "px"), AnchorPosition.TOPLEFT);
                }
                ids = flattenFrames(work, st, runs, true);
                setVisible(ids, true);
                // Frame animations are rounded to 30 fps on export, so lay the frames out on
                // a video timeline instead. Its rate is a multiple of the project rate, which
                // makes every hold a whole number of video frames.
                var each = Math.ceil(24 / st.fps), rate = st.fps * each, initial = 5 * rate;
                makeTimeline(rate);
                for (i = 0; i < ids.length; i++) {
                    end = at + runs[i].frames * each;
                    selectLayer(ids[i]);
                    trimLayer("moveOutTime", end - initial, rate); // layers start out 5 s long
                    trimLayer("moveInTime", at, rate);
                    at = end;
                }
                v.putPath(s("directory"), file.parent);
                v.putString(s("name"), decodeURIComponent(file.name));
                v.putClass(s("sequenceRenderSettings"), s("H264"));
                v.putString(s("ameFormatName"), "H.264");
                v.putString(s("amePresetName"), "1_High Quality.epr");
                v.putBoolean(s("useDocumentSize"), true);
                v.putBoolean(s("useDocumentFrameRate"), true);
                v.putEnumerated(s("pixelAspectRatio"), s("pixelAspectRatio"), s("document"));
                v.putEnumerated(s("fieldOrder"), s("videoField"), s("preset"));
                v.putBoolean(s("manage"), true);
                v.putBoolean(s("allFrames"), true);
                v.putEnumerated(s("renderAlpha"), s("alphaRendering"), s("none"));
                v.putInteger(c("Qlty"), 1);
                d.putObject(c("Usng"), s("videoExport"), v);
                executeAction(c("Expr"), d, NONE);
                count = st.length;
            });
            if (!new File(file.fsName).exists) throw new Error("Photoshop did not write the video.");
            return { path: file.fsName, count: count };
        }
    };

    // ------------------------------------------------------------- dispatch

    var pending = null;

    // Called by Photoshop from suspendHistory(), which only accepts a string.
    function runPending() {
        try { EDIT[pending.name].run(pending.args); }
        catch (e) { pending.error = e; }
    }

    // Even an empty undo step marks the document as changed, so commands that
    // have nothing to change must not create one.
    function needsUndoStep(name, args) {
        if (!app.documents.length) return false;
        if (name === "newTrack" || name === "adoptGroup" || name === "setFps") return true;
        var st = read();
        if (!st.tracks.length) return false;
        if (name === "setOnion") return st.onion.on || !!args.on || !!args.toggle || st.onionIds.length > 0;
        return !EDIT[name].browse || st.onion.on || st.onionIds.length > 0;
    }

    function call(name, args) {
        var units = app.preferences.rulerUnits, dialogs = app.displayDialogs, out = { ok: true, result: null };
        try {
            app.displayDialogs = NONE;
            // Changing a preference costs a panel refresh, so only when sizes matter.
            if (units !== Units.PIXELS && (OUTPUT[name] && name !== "state" || name === "motion")) app.preferences.rulerUnits = Units.PIXELS;
            args = args || {};
            if (EDIT[name]) {
                pending = { name: name, args: args, error: null };
                if (!needsUndoStep(name, args)) runPending();
                else app.activeDocument.suspendHistory(EDIT[name].label, "AM.runPending()");
                if (pending.error) throw pending.error;
            } else if (OUTPUT[name]) {
                out.result = OUTPUT[name](args);
            } else {
                throw new Error("Unknown command: " + name);
            }
        } catch (e) {
            out.ok = false;
            out.error = e.message || String(e);
            out.line = e.line;
        }
        try { out.state = publicState(read()); } catch (e2) { out.state = null; }
        if (app.preferences.rulerUnits !== units) app.preferences.rulerUnits = units;
        app.displayDialogs = dialogs;
        return toJSON(out);
    }

    return { call: call, runPending: runPending };
})();
