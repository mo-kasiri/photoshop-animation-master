# Animation Master for Photoshop

A free panel for frame-by-frame animation inside Photoshop: a multi-track timeline, onion skin, live preview, a motion generator, and export to sprite sheet, PNG sequence, GIF and MP4.

**Requirements:** Windows and Photoshop 2020 (21.x) or 2021 (22.x).

**Status:** early release. The Photoshop commands were tested on Photoshop 2020 (21.2); the panel interface has so far been tested in a browser with a simulated Photoshop. Photoshop 2021 is supported by design but has not been tested yet. Please [open an issue](https://github.com/mo-kasiri/photoshop-animation-master/issues) if something does not work, and include your Photoshop version.

## Install

1. Click **Code > Download ZIP** on this page and extract it.
2. Open PowerShell in the extracted folder and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File install.ps1
   ```

3. If it warns that Photoshop will not load unsigned panels, run it again with `-AllowUnsigned`:

   ```powershell
   powershell -ExecutionPolicy Bypass -File install.ps1 -AllowUnsigned
   ```

   This sets Adobe's `PlayerDebugMode` option for your Windows user. It lets Adobe apps load **any** unsigned panel you install, not only this one, so only install panels you trust.
4. Restart Photoshop, then open **Window > Extensions > Animation Master** and dock it where you like.

To remove the panel, run `install.ps1` with `-Uninstall`. This does not reset `PlayerDebugMode`.

## Animate

1. Open a document and click **New track**. A track is a layer group; each layer in it is a drawing.
2. Draw on the canvas with any Photoshop tool.
3. Click **+ Drawing** for the next drawing. Turn on **Onion skin** to see the drawings before (red) and after (green).
4. Drag the right edge of a drawing in the timeline to hold it longer.
5. Press play to preview at full speed.

Layers outside tracks, such as a background, stay visible on every frame.

| Control | What it does |
| --- | --- |
| Loop icon on a track | Repeats the track until the end of the animation. Otherwise it holds its last drawing. |
| Group to track | Turns a layer group you already have into a track, bottom layer first. |
| Ping-pong | Adds the drawings in reverse so a cycle plays there and back. |
| Motion generator | Adds drawings that move, rotate, scale or fade the current one, with easing. |
| Double-click a track name | Renames it. |

Keys while the panel has focus: arrows step, Space plays, N new drawing, D duplicate, O onion skin, + and - change the hold.

A drawing can also be a layer group (for example *line* and *colour*). Stepping between such drawings keeps you on the layer with the same name.

### Keys while you draw

Photoshop only lets scripts have shortcuts that work from the canvas. In a PowerShell window opened as administrator:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1 -Shortcuts
```

Restart Photoshop, then assign keys under **Edit > Keyboard Shortcuts > Application Menus > File > Scripts** to the entries starting with `AM`.

## Export

| Format | Notes |
| --- | --- |
| Sprite sheet | One transparent PNG plus a `.json` with frame size, positions and durations. In Godot, use the columns and rows shown after export as `hframes` and `vframes`. |
| PNG sequence | Numbered, transparent. |
| GIF | Loops forever. GIF timing is limited to hundredths of a second. |
| MP4 | H.264 on white, frame-exact. |

Untick **Include layers outside tracks** for sprites without the background.

## Good to know

- Everything is stored in layer names (`[anim] Body`, `3 x2`), so it saves in the PSD. Keep the `[anim]` or `[loop]` prefix if you rename a track in the Layers panel.
- With onion skin on, each step adds undo history, because the onion skin is made of temporary layers in an `[onion]` group. With it off, stepping adds none.
- Exports and previews run on a temporary copy of the document.

## Files

- `panel/jsx/engine.jsx`: everything that touches Photoshop
- `panel/js/main.js`, `panel/index.html`, `panel/css/style.css`: the panel
- `shortcuts/`: one small script per keyboard shortcut

## License

[MIT](LICENSE). This project is not affiliated with or endorsed by Adobe. Photoshop is a trademark of Adobe.
