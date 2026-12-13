# wallpaper/assets 格式说明

所有路径都**相对 `assets/`**（如 `bg/bg_rhodes_day/bg_rhodes_day.left.webp`）。
这些文件由 `export/export.py` 从本机的 PC 客户端导出，用法见 `export/README.md`，各阶段的细节见各脚本开头的注释。

## 通用约定
- 图片：**无损 WebP**（`lossless, exact`）。
  - 直通 alpha（未预乘），`alpha=0` 处的 RGB 原样保留（采样、预乘时可用）。
  - 例外：动态立绘图集页按客户端原样存，是否预乘看 `dynamic.pma`（见下）。
- 文件名里的 `#` 一律换成 `__`（URL 里 `#` 是片段符）；`+` 保留。catalog 里的 `id` 保留原值。
- 坐标都是 Unity 原值：y 向上，RectTransform 的 `pos` = anchoredPosition，`size` = sizeDelta。

## catalog.json
```
{
  format: "home-wallpaper-catalog", version: 1,
  client: { version: "26-12-04-…", package: "26-11-22-…", data: [游戏数据表 data_version.txt 各行] | null },
  sortingLayers: [ { index, name, uniqueID, id } ],   // TagManager.m_SortingLayers 原顺序
  layers: [ "Default", "TransparentFX", … ],          // GameObject layer 0..31 的名字
  backgrounds: [ … ], musics: [ … ], operators: [ … ],
  defaults: { background: "bg_rhodes_day", music: "music_bg_default" }
}
```

### sortingLayers
- `index` 是排序先后（小的先画）。
- `uniqueID` 是无符号原值；`id` 是有符号 int32，等于渲染器里的 `m_SortingLayerID`，用它查找。
- Unity 排序：渲染队列 < 2500 的不透明物体先画。
- 透明队列（≥ 2500）里依次比：sorting layer 的 `index` → `sortingOrder` → 渲染队列（material `queue`）→ 到相机距离（远的先画）。

### backgrounds[]
```
{
  id, name, desc, type ("BASE"|"VARIABLE"|…), sortId, changeRule ("NONE"|"TIME"),
  forms: [ { id, music, left, right, preview, size: [1820, 1024] } ],
  timeRule: [ { form, startHour } ] | null,     // 本地时间；按 startHour 找最后一个 ≤ 当前小时的
  player: { img, pos:[x,y], size:[w,h], scale:[sx,sy], pivot:[px,py], anchor:[[minx,miny],[maxx,maxy]],
            preserveAspect, color:[r,g,b,a], layer } | null,
  effects: { front, bg, camera },               // 场景文件路径或 null
  effectStats: { front|bg|camera: { nodes, particleSystems, meshRenderers, animators, textures, meshes } }
}
```
- `left` / `right`：imgLeft / imgRight 的 sprite rect（每张 910×1024，贴图 912×1024 多出的 2 px 是填充）。
  - 大厅 `img_holder` 里：左图锚点 (0,0)–(0.5,1)，右图 (0.5,0)–(1,1)，各占 panel_background（2950×1659.5）的一半，拉伸铺满。
- `preview`：imgCompress（500×281）。
- 多形态（星迹）：两个 form 各有左右图；形态切换时 `to_form` 组（CanvasGroup）淡入。
- `player`：博士小人，`player_container`（panel_background 中心，Canvas sortingOrder -15）里的 RectTransform。
  - 图片按 `size` 拉伸（`preserveAspect` false），再乘 `scale`。
  - 例：bg_rhodes_day pos(-850,-50) size(241.1,853.0) scale 0.86。
- `effects` 挂点：
  - `front` → `effect_holder_front`（front_view 原点，世界坐标，透视相机看它）。
  - `bg` → `effect_holder_background`（panel_background 里，背景板坐标系）。
  - `camera` → `effect_holder_camera`（front_camera 的子节点，跟相机走）。

### 场景文件 `fx/scenes/<bgId>.<front|bg|camera>.json`
由 `export/fxpack.py` 写，壁纸的 `js/src/fx/` 读：
```
{ format: "dyn-scene", version: 1, key,
  prefab: <export/fx.py 写的预制体描述：节点、粒子系统、渲染器、材质、clip、行为>,
  textures: { <key>: { path, w, h, wrapU, wrapV, filter, mips, srgb, alpha, format } },
  meshes: { <key>: path } }
```
- **没有裁剪**：所有节点、粒子、网格、Animator、clip、Torappu.Fx 行为都在。
- 路径相对 `assets/`，不带内容哈希段。
- 贴图无损 WebP，没有半尺寸副本。
- 每个节点多了：
  - `layer`（GameObject.m_Layer，名字查 `catalog.layers`；大厅特效是 15 = EFFECT）。
  - `tag`（非 Untagged 时）。
  - 若有：`sortingGroup {layerID, order, enabled}`、`canvas {…}`、`canvasGroup {alpha}`、`rect {…}`、`image`/`rawImage`（UI 图，贴图进 textures）。
- 渲染器排序字段原样在渲染器对象里：`m_SortingLayerID`（对 `sortingLayers[].id`）、`m_SortingLayer`、`m_SortingOrder`、`m_Enabled`。
- 行为挂的 AnimationClip（如星迹根节点 `Torappu.UI.UIAnimationClipHolder._clips`）以持有它的节点为 owner 解析路径，曲线都有 `node`。
- 贴图、网格按内容命名（`<名字>-<sha1 前 8 位>`），多个场景共用同一文件。

### musics[]
```
{ id, name, bank, bankResolved, intro, loop, introSamples, loopSamples, sampleRate, channels,
  volume, crossfade, delay, fadeStyleId, introPath, loopPath }
```
- audio_data.musics 全表的元数据都在（客户端 2026-12-04 版是 248 首）。
  - 只有大厅背景用到的曲目带音频：这一版是 51 条，去掉别名后 36 首、55 个文件。
  - 其余曲目的 `intro`、`loop`、`introSamples`、`loopSamples`、`sampleRate`、`channels` 都为 null。
- `bank` 经 `bankAlias` 解析到 `bankResolved`，再取 bgmBanks 的 intro/loop。
- 音频文件 `bgm/<clip>.ogg`，由 `export/bgm.py` 和 `export/fsb_ogg.py` 生成：
  - 就是游戏自己的 Vorbis，没有重新编码。从 FSB5 里取出原始音频包，重新封装成 Ogg：
    - identification 头和 comment 头是重建的；
    - setup 头按 FSB5 记录的 CRC32，从 python-fsb5 的头表里查（`export/vendor-fsb5/`，MIT 协议）。
  - 大多是 44100 Hz 立体声，少数是 48000 Hz（如 music_elitelounge_1、music_bg_little_pony），见 `sampleRate`。
  - `introSamples` / `loopSamples` 是 FSB5 头记录的样本数，等于游戏解码出的长度。播放器解码后按这个数裁剪：浏览器解码 Ogg 时，结尾会多出几十个样本。
    - 48 kHz 的曲子由浏览器重采样到 44100，样本数按比例换算。
  - 带音频的部分有 `introStart` / `loopStart`，都是 0：文件里没有衔接用的填充。
  - 播放：intro 播完紧接 loop，loop 整段循环，和游戏一样不做淡化，游戏按 DSP 时钟排程。
    - 换曲时，按该曲的 `crossfade` 交叉淡化，大厅曲目全是 1 秒。
    - `fadeStyleId` 大厅曲目都为空。
  - 源音频有少数峰值略超过满刻度，浏览器的浮点解码会保留原值。

### operators[]
```
{ charId, name, illusts: [ { id, label, skinId, tmplId?, phases, brand, static?, dynamic? } ] }
```
- `label`：默认立绘按 skin_table.buildinEvolveMap 给「精英0/1」「精英2」。
  - 阿米娅例外：表里精英 1 是 `char_002_amiya#1+`，所以是「精英0」`_1`、「精英1」`_1+`、「精英2」`_2`。
  - 升变形态（`tmplId` ≠ `charId`，如 char_1001_amiya2）：「近卫 精英2」「医疗 精英2」。
  - 时装用时装名（skin_table displaySkin.skinName），`brand` 是系列名。
- 排序：默认立绘按精英阶段，时装按获得时间。

#### static
```
{ img, pos:[x,y], size:[w,h], pivot, scale:[sx,sy], anchor, preserveAspect, color,
  spriteRect:[x,y,w,h], spritePivot:[px,py], imageSize:[w,h],
  extra: { skinOffset?: { enablePos, pos, enableSize, size }, storeValues?, illustOffset?, illustSize? } }
```
- `img`：prefab `illust_<id>` 的 Image sprite 区域，[alpha] 贴图合并成 alpha（直通）。
- `pos` / `size` / `pivot` / `scale`：prefab 根 RectTransform，就是游戏里的 DEFAULT 布局（主页默认用它）。
  - `preserveAspect` 为 true 时按比例放进 `size`（立绘都是方图，实际等于铺满）。
- `extra.skinOffset`：UICharIllustAdditionOffset._skinOffset（SKIN 布局，ApplySkinOffset 用）。
- `extra.storeValues`：StoreValueComponent 的原值；`illustOffset` / `illustSize` 是解析后的 ILLUST_OFFSET / ILLUST_SIZE。
- 运行时不一定用 `extra`。

#### dynamic
```
{ key, skel, atlas, pages:[…], scene,
  cameraSize, maxSize:[w,h], adjustes:[ {offset:[x,y], size:[w,h]} ],   // 下标 = DynIllustAdjustType：0 DEFAULT 1 SKIN 2 HOME_PAGE
  rootPos:[x,y,z], rootRot:[x,y,z,w], rootScale:[x,y,z], layer,
  animation, loop, timeScale, pma, pmaVertexColors, tintBlack, separatorSlotNames, skeletonScale,
  actions: { special?:[node…], start?:[node…], interact?:[node…], idle?:[node…] }, animators:[node…],
  holders, fixFxDelay, animTimeFixed, extraTrackAnimations, pageSizes, atlasSizes, skeletons? }
```
- 文件在 `dyn/<key 里 # 换成 __>/`。
- `skel`：Spine **3.8.99** 二进制骨骼，原样。
- `atlas`：图集文本原样，只把页名行改成导出的 `.webp` 文件名（和 atlas 同目录）。
- `pages`：客户端 `_MainTex` 的 RGB 加 `_AlphaTex` 的 A（有的话），原样存，无损。尺寸和 atlas 的 `size:` 一致（`pageSizes` / `atlasSizes`）。
- `pma`：页面 RGB 是否已预乘 alpha。
  - `true`：按预乘混合（ONE, ONE_MINUS_SRC_ALPHA），**不要再乘 alpha**；pixi 里贴图 `alphaMode` 设成已预乘。
  - `false`：直通 alpha（客户端材质带 `_USEBLEED_ON`，alpha 0 处 RGB 有渗色），上传时预乘或用直通混合。
  - 判据见 `export/pma.py`：看图集边缘半透明像素的亮度是否随 alpha 变暗，再和材质关键字 `_USEBLEED_ON` 对照。
- `pmaVertexColors`、`tintBlack`、`separatorSlotNames`、`animation`（`_animationName`，都是 Idle）、`loop`、`timeScale`：根节点 SkeletonAnimation 的字段。
- `skeletonScale`：SkeletonDataAsset.scale（0.01：骨骼 1 px = 0.01 Unity 单位）。
- `cameraSize`：DynIllust 正交相机 size（半高，Unity 单位）；`maxSize`：RT 尺寸（2048²）。
- `adjustes`：主页用下标 0（DEFAULT）：RawImage anchoredPosition = offset、sizeDelta = size。有的只有 2 项。
- `rootPos` / `rootScale`：预制体根节点的 localPosition / localScale（骨骼和场景都在它下面）。
- `layer`：27（UI_RT_PS）。
- `actions`：DynIllust._particles 按 action 分组的根节点 id（1 special、2 start、3 interact；0 是 idle）。这些节点在场景里**都在**，运行时按动作开关。
- `animators`：DynIllust._animators 的节点 id。
- `skeletons`：一套里有多个 SkeletonDataAsset 时才有（大多只有 1 个）。

#### dynamic 的场景文件 `dyn/<key>/scene.json`
- 同上面的 dyn-scene 格式，**没有裁剪**：动作组的节点全部保留。
- Spine 自己的材质（shader 名含 Spine/Skeleton）不导出贴图，`textures` 里对应项是 `tex: null`；骨骼画面由 skel/atlas/pages 提供。
- `prefab.dyn`：
  - `animatorStates { <node>: { default: {state, clip, speed, loop}, states:[…] } }`
  - `illust { class, cameraSize, maxSize, actionRoots }`
  - `spine { class, data, animation, separatorSlotNames, tintBlack, pma（= pmaVertexColors）, scale }`
  - `separator`（有 SkeletonRenderSeparator 时）
  - `skeletons`：每个骨骼的 skel/atlas/pages 和挂在哪个节点（`users[].node`）。
- 节点上的 `layer`、`sortingGroup`、渲染器排序字段同背景特效。
