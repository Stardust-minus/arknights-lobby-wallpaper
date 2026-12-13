# 【明日方舟】大厅 Arknights Lobby

<img src="wallpaper/preview.jpg" width="240" align="right" alt="封面">

把明日方舟 PC 客户端的主界面大厅做成 Wallpaper Engine 网页壁纸：大厅背景、助理立绘（静态 / 动态）、大厅 BGM，镜头随鼠标轻微晃动。镜头、立绘位置和背景构图按客户端的数据还原。

**本仓库只有代码，不含任何游戏素材。** 素材由 `export/` 从你自己安装的客户端里导出，只在你自己的电脑上使用。

## 功能
- 大厅背景，带客户端里的动态特效；可指定、每次启动随机，或按时间轮换。
- 助理立绘：每名干员的全部服装，可选静态或动态立绘；收藏后可按间隔轮换。
- 大厅 BGM：用的是游戏原始音频，前奏和循环无缝衔接，换曲时交叉淡化，和客户端一致。可选跟随背景、指定曲目或关闭。
- 立绘大小、动态立绘自带场景的大小可以分开调，也可以联动；按住画面拖动调整立绘位置。
- 面板里可按职业、首字母筛选干员；搜索自带屏幕键盘（Wallpaper Engine 不把键盘输入传给壁纸），输入拼音首字母或英文名，如 `zxskd`、`skadi`。
- 镜头视差的开关和强度、只显示人物、面板大小、帧率显示。

## 截图
![设置面板：设置页和背景音乐页](docs/screenshots/panel.jpg)

面板的「设置」和「背景音乐」两页。为了不在仓库里放官方美术，截图隐藏了壁纸画面和头像；实际使用时面板浮在大厅画面上。

## 使用

需要：
- 自己合法安装、已更新到最新的**明日方舟 PC 客户端**；
- Python 3（版本和依赖见 [export/README.md](export/README.md)）；
- Wallpaper Engine。

1. 导出素材：
   ```
   pip install -r export/requirements.txt
   python export/export.py --client <客户端目录> [--out wallpaper/assets] [--jobs N]
   ```
   导出会写入 `wallpaper/assets/`，体积约 4–5 GB，取决于客户端版本。参数和说明见 [export/README.md](export/README.md)，素材目录格式见 [docs/FORMAT.md](docs/FORMAT.md)。
2. 安装 pixi-spine（动态立绘需要）：导出脚本最后会自动执行，也可以单独运行
   ```
   python tools/get_vendor.py
   ```
   它从 npm 下载 pixi-spine 4.0.6，校验后打上本仓库的补丁，放到 `wallpaper/vendor/`。pixi-spine 里的 Spine 运行时使用 Spine Runtimes License，见下文「许可」。
3. 在 Wallpaper Engine 里用「打开壁纸」，选择 `wallpaper/project.json`。用「打开」而不是「添加」：添加会把整个文件夹复制一份。

### 面板
- **打开 / 关闭**：双击桌面空白处，或点右上角按钮。按钮 5 秒没有点击会自动隐藏，点一下屏幕就会出现。
- **助理立绘**：选干员 → 选服装（静态 / 动态），★ 收藏。
- **大厅背景**、**背景音乐**：选择和轮换方式。
- **设置**：立绘大小、立绘背景大小、立绘位置（「调整立绘」后按住画面拖动）、镜头视差、动态立绘开关、只显示人物、音量、面板大小、帧率显示。
- 所有选项都保存在壁纸自己的存储里，Wallpaper Engine 的属性栏没有控件。

## 开发
```
npm install
npm run build        # wallpaper/js/src → wallpaper/js/wallpaper.js，并生成 wallpaper/project.json
```
构建好的 `wallpaper/js/wallpaper.js` 已提交到仓库，只用壁纸不需要装 Node。改了 `wallpaper/js/src` 就要重新构建。

目录：
- `wallpaper/`：壁纸本体（`index.html`、`js/src` 源码、`vendor/`；`assets/` 由导出生成，不在仓库里）
- `export/`：从客户端导出素材的 Python 脚本
- `tools/`：构建脚本、`get_vendor.py`
- `docs/FORMAT.md`：素材目录和 `catalog.json` 的格式

## 许可
- 本仓库代码使用 [GPL-3.0-or-later](LICENSE)。
- 特效运行时（`wallpaper/js/src/vfx/`、`wallpaper/js/src/fx/` 的一部分）、`export/fx.py` 和 pixi-spine 补丁改编自 [Stronghold-Protocol](https://github.com/Stardust-minus/Stronghold-Protocol)（GPL-3.0-or-later），2026 年 12 月为本壁纸修改。
- 第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。其中 **Spine 运行时**（pixi-spine 内含，以及本仓库对它的补丁）使用 [Spine Runtimes License](tools/spine/SPINE-LICENSE)：只有在 Spine Editor 许可条款覆盖的情况下才能使用，或者每个使用者都要有自己的 Spine Editor 许可。动态立绘依赖它；不安装 pixi-spine 时，壁纸仍可显示静态立绘。

## 声明
- 本项目是非官方的爱好者作品，与上海鹰角网络科技有限公司（Hypergryph）及其关联方无关。
- 「明日方舟」及相关名称、立绘、背景、音乐、字体等游戏内容的版权归其所有者。本仓库不包含这些内容。
- 导出的素材仅供你在自己的电脑上个人使用，请勿再分发，包括上传到创意工坊或其他网站。

---

## English
The Arknights PC lobby as a Wallpaper Engine web wallpaper: lobby backgrounds with their effects, assistant illustrations (static and animated), the lobby BGM (the game's own audio, seamless intro-to-loop) and mouse parallax. All options are in the wallpaper's own panel: double-click an empty spot on the desktop, or click the top-right button.

Screenshot of the settings panel: [docs/screenshots/panel.jpg](docs/screenshots/panel.jpg) (the wallpaper itself and the avatars are hidden so that no game art is stored here).

**This repository contains code only, no game assets.** To use it:
1. `pip install -r export/requirements.txt`, then `python export/export.py --client <your Arknights PC client folder>`. This writes `wallpaper/assets/` from your own installation (see [export/README.md](export/README.md)).
2. `python tools/get_vendor.py` installs pixi-spine 4.0.6 (needed for animated illustrations), patched. The export runs it at the end.
3. In Wallpaper Engine, use *Open wallpaper* and select `wallpaper/project.json`.

Code: GPL-3.0-or-later. The effects runtime (`wallpaper/js/src/vfx/`, parts of `wallpaper/js/src/fx/`), `export/fx.py` and the pixi-spine patches are adapted from [Stronghold-Protocol](https://github.com/Stardust-minus/Stronghold-Protocol) (GPL-3.0-or-later), modified in December 2026. pixi-spine's Spine runtimes and this repository's patches to them are under the Spine Runtimes License ([tools/spine/SPINE-LICENSE](tools/spine/SPINE-LICENSE)). This is an unofficial fan project, not affiliated with Hypergryph. The exported assets belong to their owners; keep them for personal use and do not redistribute them.
