# Matrix Vision for Quest 3

This is a mixed-reality WebXR app. It turns your room into falling green "digital rain" on the Quest 3.

## How it works
- It uses **WebXR mesh detection** to get the room scan that Quest builds during Space Setup. If no scan exists, it falls back to the detected planes.
- A shader draws the code on every surface:
  - The code is placed by world position, so it stays fixed to your walls, floor, ceiling and furniture.
  - On walls the rain falls down. Each column has its own speed and trail length, and the glyphs flicker.
- **Live depth sensing:** the headset's depth sensor shows the code on things the room scan doesn't have, such as people, pets and furniture that has moved.
  - Each depth pixel is turned back into a 3D position and gets the same rain.
  - Silhouette edges glow.
  - The depth layer is pushed back about 5 cm, so the cleaner room mesh wins on walls and only things that stick out in front of it come from live depth.
  - If there's no room scan, live depth alone still draws your surroundings, up to about 5 m away.
- Your **hands and controllers** are rendered as code too, with finer and brighter glyphs.
- When the session starts, the room is revealed by a wave of code that spreads out from where you stand.

## Controls
| Input | Action |
|---|---|
| Pinch / trigger | Switch between **Matrix** (reality hidden, black void plus code) and **Overlay** (passthrough plus code) |
| Grip | Change the glyph size |

## Requirements
- Quest 3 or 3S with **Space Setup** completed (Settings → Physical Space → Space Setup). If the app finds no scan, it offers to start one.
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

**Desktop preview:** open the page in any desktop browser. It shows a simulated room, and you can drag to look around. A simulated depth sensor adds a figure walking back and forth, so you can see the live-depth layer without a headset.

## Ideas for next steps
- Package it as a store app: wrap it as a PWA with Meta's PWA tooling, or port the shader to Unity and use the Passthrough Camera API.

## Safety
With live depth, people and objects within about 5 m show up in Matrix mode. Depth sensing is low-resolution, though, and thin things can still be missed, such as chair legs and cables. Use Overlay mode when you're moving around.
