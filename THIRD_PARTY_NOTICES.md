# Third-party notices

## Shipped in this repository

| Component | Where | License |
|---|---|---|
| pixi.js 7.4.2 | `wallpaper/vendor/pixi.min.js` | MIT, © 2013-2023 Mathew Groves, Chad Engler — full text in `wallpaper/vendor/LICENSE-pixi.js` |
| python-fsb5 Vorbis setup-header table | `export/vendor-fsb5/vorbis_headers.py` | MIT, © 2016 Simon Pinfold — full text in `export/vendor-fsb5/LICENSE` |
| Patches to the Spine runtimes of pixi-spine, and the two-colour tint | `tools/get_vendor.py` (patch code), `tools/spine/two-color-tint.js` | These modify / extend the Spine Runtimes and fall under the Spine Runtimes License — `tools/spine/SPINE-LICENSE` |

## Adapted from Stronghold-Protocol

The effects runtime (`wallpaper/js/src/vfx/`, parts of `wallpaper/js/src/fx/`), `export/fx.py` and the pixi-spine
patch code come from [Stronghold-Protocol](https://github.com/Stardust-minus/Stronghold-Protocol) (GPL-3.0-or-later, © its contributors) and were modified
for this wallpaper in December 2026. This repository is GPL-3.0-or-later as a whole (`LICENSE`).

## Installed on your machine, not shipped

| Component | How | License |
|---|---|---|
| pixi-spine 4.0.6 | `python tools/get_vendor.py` downloads it from the npm registry and patches it into `wallpaper/vendor/pixi-spine.js` | pixi-spine's own code: MIT (© Ivan Igorevich Popelyshev); the Spine Runtimes it contains: **Spine Runtimes License** (© Esoteric Software LLC, `tools/spine/SPINE-LICENSE`) |
| UnityPy and the other Python packages of `export/requirements.txt` | `pip install -r export/requirements.txt` | their own licenses (UnityPy: MIT) |
| rolldown 1.2.14 (development only) | `npm install` | MIT |

### About the Spine Runtimes License
The Spine Runtimes may be integrated into software only under the terms of the Spine Editor License Agreement, or
provided that **each user obtains their own Spine Editor license**
(<http://esotericsoftware.com/spine-editor-license>). The animated illustrations (动态立绘) of this wallpaper are drawn
with them. Make sure your use is covered before you install pixi-spine; without it the wallpaper still shows the static
illustrations.

## Not shipped: game content
Everything under `wallpaper/assets/` — illustrations, backgrounds, effects, music, the UI fonts — is extracted by
`export/` from **your own** installation of the Arknights PC client. It belongs to its owners (Hypergryph and the
fonts' authors), is not part of this repository and must not be redistributed.
