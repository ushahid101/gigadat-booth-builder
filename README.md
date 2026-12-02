# Gigadat Booth Builder

Sims-style isometric booth builder for tradeshow mockups. No build step: static ES modules + a vendored copy of three.js (r170).

## Run

```bash
cd /Users/ushahid/gigadat-booth-builder && python3 serve.py 5200
```

Open http://localhost:5200 (ES modules need a server, `file://` won't work). Any static host works for deployment.

## Units

1 grid square = **1 ft = 100 px** of artwork. A 10 ft × 8 ft wall face wants a 1000 × 800 px image; the Designs section shows the exact visible size of every face (corners are mitred, so a wall's face length can differ slightly from its grid length).

## How it works

The left menu is one scrolling list — jump with the chips at the top, collapse any section with its header. The booth starts at **8 × 8 ft**.

| Section | What it does |
|---|---|
| Booth | Project name and custom size (W × D ft). A **FRONT** arrow sits outside the booth pointing in; click it to move the front to another side. |
| Walls | **Draw wall** (`W`): hover a grid edge, click-drag along the grid; each wall is a 4" slab with an Inside and Outside face (`Wall A - Inside`). **Select** (`V`): click a wall, then drag an end handle to resize or drag the wall to move it — its doors/screens move with it. Walls meet in flush mitred / butt joints, so a colour runs the full face. |
| Doors | Pull (hinged) with **Single panel** or **Two panels**, or sliding, with a size. Each panel can be an opening door or a fixed panel, and has its own Solid / Translucent / Transparent material (e.g. one glass door beside one solid door). PNG artwork keeps its transparency on glass. Drag the tile onto a wall, or click it then click a wall, or click a wall and use the **+** that appears. Cuts a real opening. Drag a door along its wall (`Shift` snaps to the grid); open/close it per door. |
| Objects | Library: chair, bar stool, armchair, sofa, rectangular / round / coffee table. Or a **custom** box (name, W/L/H, colour). Drag on the floor (`Shift` snaps), `R` rotates 90°. Hover or click any wall, object, door or screen to see its name in a tooltip. |
| LED screens | Mount on a wall's Inside or Outside face. Size presets (55″, 65″, 75″, video wall) or custom. Drag to reposition. Content is an image, a colour, or a looping MP4/WebM (≤ 25 MB, muted). |
| Designs | Click any wall, door, object or LED screen and its **colours, images (JPG/PNG, video for LED) and fit are edited right in its own card** — no trip to another section. The Designs section is still there as an overview of every face and its comments. |
| Preview (top right) | Drag or scroll sideways to rotate, scroll/pinch to zoom, click any face to see its design. |

Views: **Isometric** (default, ⟲ ⟳ rotate in 90° steps) and **3D** (right-drag / Alt-drag / sideways scroll to orbit freely; middle-drag or Shift+right-drag pans). Walls between the camera and the booth interior auto-fade while building.

Shortcuts: `W` draw walls, `V` select, `R` rotate object, `Delete` remove, `Ctrl/⌘ Z` undo, `Shift+Ctrl/⌘ Z` redo, `Esc` cancel / deselect / exit preview.

The booth **autosaves** to the browser (IndexedDB) a moment after every change and is restored when you reopen the page. The status next to the project name shows "All changes saved". Autosave is per browser/computer; use **Save** for a file you can send around, and **New** to start a blank booth.

Save writes a `.booth.json` (images and videos embedded); Open reads it back (older files open fine). Export PNG saves a 2× still of the current camera angle.

## Layout

- `src/state.js` – document model, store, undo/redo, actions, placement validators. Faces have stable keys (`wall:<id>:inside`, `door:<id>:inside`, `screen:<id>:screen`, `object:<id>:front`) that comments attach to.
- `src/geometry.js` – pure wall-joint maths (mitre / butt / flat ends, door-safe ranges).
- `src/wallmesh.js` – builds a wall's geometry from that shape, with door openings cut through.
- `src/models.js` – library furniture models.
- `src/engine.js` – three.js scene, camera, picking, wall drawing/editing, door/LED placement, front arrow, video textures.
- `src/ui.js` – the scrolling menu, "+" menu, top bar, preview face viewer, share dialog.
- `src/io.js` – image/video import, save/load, PNG export.

## Sharing + comments (needs one-time Supabase setup)

**Share → Publish booth** uploads the artwork and a copy of the booth and gives you a link (`?s=<id>`). Stakeholders open it with no login: a read-only 3D preview where they click any wall/object face to see its design and leave comments (name only, threaded replies, resolve). Faces with comments get a pin in the 3D view; designers see the same pins and a 💬 badge per face in the Designs section. LED-screen videos are uploaded too (up to 25 MB each). **Publish update** pushes a new version to the *same* link (open stakeholder tabs update themselves) and comments stay attached to their faces.

Setup (about 5 minutes): follow [`supabase/SETUP.md`](supabase/SETUP.md) — create a Supabase project, run [`supabase/setup.sql`](supabase/setup.sql), paste the project URL + anon key into [`src/config.js`](src/config.js), and host the folder somewhere stakeholders can reach (a `localhost` link only works on your own computer).

The project file holds the booth's edit key (created on first publish), so a `.booth.json` can publish updates to its link — send stakeholders the link, not the file.
