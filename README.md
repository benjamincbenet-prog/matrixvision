# Matrix Vision for Quest 3

This is a mixed-reality WebXR app for the Quest 3 with two looks:
- **Vision** (the default): the passthrough camera image is edge-detected, so the real world appears as glowing green lines on a dark, grainy green background.
- **Matrix:** your room becomes falling green "digital rain".

## How it works
### Vision mode
- Quest Browser exposes the headset's two front cameras as ordinary webcams. The app opens both with `getUserMedia`, and each eye uses its own camera, so the effect stays in 3D.
- A Sobel edge filter runs on each camera image. You can adjust line strength, sensitivity and thickness, and how bright the dim background image is.
- Quest doesn't expose camera calibration to web pages, so the image is mapped using an adjustable **camera FOV** and **X/Y offsets**. Tune these until the lines sit on top of the real objects.
- **Press ALLOW CAMERA before entering.** The permission prompt can't appear inside immersive mode. After the first time, the camera starts automatically.
- Without camera access, Vision mode falls back to outlines from the depth sensor.

### Matrix mode
- **Everything comes from live depth.** The headset's depth sensor sees whatever is in front of you each frame: walls, furniture, people, pets and things you've moved.
  - Each depth pixel is turned back into a 3D position, and a shader draws falling code on it.
  - The code is placed by world position, so it stays fixed to surfaces as you move. On walls the rain falls down. Each column has its own speed and trail length, and the glyphs flicker.
- **Edges** are found in a separate pass at depth-map resolution and smoothed, so outlines come out clean rather than blocky. There are two kinds:
  - **Silhouettes:** the outline of anything in front of something else, such as people, chairs or door frames.
  - **Corners:** creases where flat surfaces meet, such as wall corners, the edge between floor and wall, and table edges. Depth readings are averaged before this check, so sensor noise doesn't make flat surfaces sparkle.
- **Built for walking around:**
  - **Passthrough** lets a dimmed view of the real room show through behind the code.
  - **Proximity glow** fills in anything within about a metre, so obstacles stand out.
- **Room scan (optional):** this uses the scan Quest makes during Space Setup. It adds code beyond the depth sensor's range (about 5 m) and is steadier on walls. When it's on, live depth only draws what sticks out in front of the scan.
- Your **hands and controllers** are rendered as code too, with finer and brighter glyphs.
- When the session starts, a wave of code spreads out from where you stand and reveals the room.

## Controls
| Input | Action |
|---|---|
| Pinch / trigger | Cycle through **Vision → Matrix → Overlay** |
| Hold pinch / trigger (0.7 s), or **B / Y** | Open or close the **settings panel**. Point at it and pinch or pull the trigger to choose. |
| Grip | Turn the effect **off or on** (plain passthrough) |
| **A / X** | Switch to the next colour-shift mode |

## Settings
These are remembered between sessions. The panel has four tabs: VIEW, EDGES, CAMERA and CODE. In the desktop preview, the **SETTINGS** button top right opens the same options.

| Setting | What it does |
|---|---|
| Mode | **Vision** (camera edge view), **Matrix**, **Overlay** or **Off**. Off means plain passthrough, plus depth outlines if those are on. |
| Passthrough | In Matrix mode, how much of the real world shows through behind the code (0 = none, 10 = all). The default is 3. |
| Proximity glow | Fill in surfaces within about a metre, so you don't walk into things |
| Room scan | Also use the Space Setup room scan. It's off by default, so everything comes from live depth. |
| Depth edges | Glowing outlines from the depth sensor, used in Matrix, Overlay and Off |
| Corner edges | Also outline creases, such as wall corners, steps and table edges |
| Edge strength | How bright the outlines are (1–10) |
| Edge sensitivity | How small a depth jump counts as an edge (1–10). Higher values outline more. |
| Edge thickness | How wide the outlines are (1–5) |
| Edge colour | Green, white, red or cyan |
| Line strength / sensitivity / thickness | Vision mode's camera edge lines |
| Background | How bright the dim camera image is behind the lines in Vision mode (0 = black) |
| Camera FOV, offset X / Y | Line the camera image up with reality |
| Glyph size | 20–80 mm |
| Code colour | Green, red, blue, amber or white |
| Colour shift | **Off**; **Cycle**, where the whole scene slowly changes hue; **Rainbow**, where hue varies across the room and moves over time; or **Glitch**, where the RGB channels split, with occasional bursts |
| Shift speed | How fast colour shifts move (1–10) |

## Requirements
- Quest 3 or 3S with an up-to-date Quest Browser (needed for WebXR depth sensing). Space Setup is only needed if you turn on Room Scan.
- Use the Quest Browser and allow "spatial data" when it asks.
- The page must be served over **HTTPS** or from `localhost`.

## Running it

**Option A: USB with no certificates (fastest for development)**

1. Start a server on your computer:
   ```bash
   npx http-server -p 8080 -c-1
   ```
2. With the headset connected over USB and developer mode on, run:
   ```bash
   adb reverse tcp:8080 tcp:8080
   ```
3. In the Quest Browser, open `http://localhost:8080` and press **ENTER THE MATRIX**.

**Option B: host it anywhere with HTTPS.** For example, push the folder to GitHub Pages, Netlify or Cloudflare Pages. Then open the URL in the Quest Browser.

**Desktop preview:** open the page in any desktop browser. Vision mode uses a simulated camera image of a textured room. Press ALLOW CAMERA to use your webcam instead. It shows a simulated room, and you can drag to look around. A simulated depth sensor adds a figure walking back and forth, so you can see the live-depth layer without a headset. To see the headset settings panel on desktop, add `?panel` to the URL.

## Ideas for next steps
- Package it as a store app: wrap it as a PWA with Meta's PWA tooling, or port the shader to Unity and use the Passthrough Camera API.

## Safety
Live depth shows people and objects within about 5 m. Proximity glow and the default passthrough level of 3 make obstacles nearby easy to see. Depth sensing is low-resolution, though, so thin things such as cables and chair legs can still be missed. Raise **Passthrough** or switch to Overlay if you need to see more of the real world. Quest's own boundary still works as usual.
