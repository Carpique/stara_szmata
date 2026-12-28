# Stara Szmata

## ▶ Play it: [carpique.github.io/stara_szmata](https://carpique.github.io/stara_szmata/)

Runs in any browser with WebGPU, such as a current Chrome, Edge or Safari. Nothing to install.

A browser toy: a piece of fabric falls on a 3D character, and you move the character with your own body, through your webcam. *Stara szmata* is Polish for "old rag".

![Froggy](public/miniatures/froggy.png) ![Cool Banana](public/miniatures/cool-banana.png) ![Teddy](public/miniatures/teddy.png)

The fabric is simulated on the GPU. Your pose is read by MediaPipe in the browser, so the camera picture never leaves your computer. The browser downloads MediaPipe's pose model (9 MB) from Google when the camera is first used.

## How it works

The fabric simulation is based on the paper [Neural Deformable Optimizer (NeDO)](https://zhoujingyu.com/nedo/) by Zhou et al., through its browser version, [NeDO-Web-Sim](https://github.com/scottstts/NeDO-Web-Sim). Getting it to run in real time next to the pose tracking took two compromises:

- **Self-collision detection is off**, so folds of the fabric can pass through each other. You can switch it on in the settings, if your GPU can take it.
- **Pose tracking runs on the CPU**, which leaves the whole GPU to the fabric.

It runs smoothly on Apple M4 and M5, the only chips it has been tested on so far.

## Running it

You need [Node.js](https://nodejs.org) 22.12 or newer and a browser with WebGPU, such as a current Chrome, Edge or Safari.

```sh
git clone https://github.com/Carpique/stara_szmata.git
cd stara_szmata
npm install
npm run dev
```

Open the address it prints and click an avatar. It starts with recorded moves, and the camera takes over when it is ready. Without a camera, the recorded moves carry on.

## Controls

| | |
|---|---|
| **Space** | pause or continue |
| **Enter**, or the **fabric, lower left** | drop a new fabric |
| **Miniature, lower left** | change the avatar |
| **Settings, upper right** | the fabric's material, colour and size, camera or recorded moves, simulation quality |

If the fabric moves in slow motion, your GPU can't keep up: raise "Detail (cm, less is finer)" or lower "Steps per second" in the settings.

## Adding an avatar

Any humanoid [VRM](https://vrm.dev/en/) model can be tried. Smooth, simple bodies work best; big hair, tails and loose clothes tend to poke through the fabric.

1. Put the file in `public/avatars/`, for example `robot.vrm`.
2. Add it to the list in `src/avatars.ts`, with the file's name as its `id`.
3. Run `npm run miniatures` to draw its face for the menus.
4. Run `npm test` to check how well it fits.

The fabric doesn't collide with the model itself but with spheres and capsules that are fitted to it when it loads. "Show what the fabric feels" in the settings makes them visible.

## Development

| | |
|---|---|
| `npm test` | runs the tests |
| `npm run typecheck` | checks the types |
| `npm run build` | builds the page into `dist/` |

Every push to `main` runs the checks and publishes the page to GitHub Pages (`.github/workflows/deploy.yml`).

## Credits

- Fabric simulation: [NeDO-Web-Sim](https://github.com/scottstts/NeDO-Web-Sim)
- 3D graphics: [three.js](https://github.com/mrdoob/three.js) and [three-vrm](https://github.com/pixiv/three-vrm)
- Pose tracking: [MediaPipe](https://github.com/google-ai-edge/mediapipe) and its Pose Landmarker (full) model, by Google, Apache License 2.0
- Avatars: Polygonal Mind's 100Avatars (CC0), found through [Open Source Avatars](https://github.com/ToxSam/open-source-avatars)
- Title font: [Luckiest Guy](https://fonts.google.com/specimen/Luckiest+Guy), Apache License 2.0

## License

The code is under the [MIT License](LICENSE). The avatars and the font keep their own licenses, listed above.
