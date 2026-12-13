# 素材导出

壁纸本身不带任何游戏素材。立绘、背景、特效、BGM 和界面字体都由这里的脚本，从你自己电脑上安装的明日方舟 PC 客户端里导出，放到 `wallpaper/assets/`。导出的东西只供自己使用，版权归上海鹰角网络科技有限公司（Hypergryph），不要再分发。

## 要求

- Windows 10/11 或 Linux。
- Python 3.11 或更新的版本，3.11–3.14 都可以。目前只在 Linux 的 Python 3.14 上完整测试过。
- 官方 PC 客户端，并且已经更新到最新。导出前先启动一次游戏，等热更新下载完、进入主界面再退出。
- 磁盘：导出结果约 4.4 GB，工作目录约 50 MB。
- 内存：每个导出进程最多约 2 GB。默认进程数会按内存大小自动选。
- 网络：第一次运行时下载游戏数据表，约 40 MB，来自 [Kengxxiao/ArknightsGameData](https://github.com/Kengxxiao/ArknightsGameData)。另外 `tools/get_vendor.py` 会下载壁纸用的脚本库。不想联网可以看下面的「离线」一节。

## 安装

在仓库根目录：

```
python -m venv .venv
.venv\Scripts\activate            （Linux：source .venv/bin/activate）
pip install -r export/requirements.txt
```

## 导出

```
python export/export.py --client "D:\Games\Arknights Game"
```

`--client` 填游戏的安装目录，也就是里面有 `Arknights.exe` 和 `Arknights_Data` 的那个文件夹，直接填 `Arknights_Data` 也可以。不知道装在哪里，可以在启动器的设置里查看游戏安装位置。确认方法：目录里应该有

- `Arknights_Data\StreamingAssets\AB\Windows\hot_update_list.json`：安装包自带的素材；
- `Arknights_Data\PersistentData\Bundles\hot_update_list.json`：热更新下载的素材。这个没有也能导，只是内容停在安装包的版本。

导出按顺序分 7 个阶段：

| 阶段 | 内容 |
|---|---|
| `illust` | 静态立绘 |
| `dyn` | 动态立绘：Spine 骨骼、图集，以及立绘自带的场景和特效 |
| `bg` | 大厅背景和背景特效 |
| `thumbs` | 面板用的干员卡片、头像、职业图标、背景缩略图 |
| `fonts` | 面板用的游戏字体 |
| `bgm` | 大厅背景用到的音乐。直接取游戏自己的 Vorbis 音频，不重新编码 |
| `catalog` | 把以上合并成 `catalog.json`，格式见 `docs/FORMAT.md` |

完成后在 Wallpaper Engine 里选「打开壁纸」，打开 `wallpaper/project.json` 即可。用「添加」也行，但它会把整个文件夹复制一份到 WE 的目录里。

### 选项

| 选项 | 作用 |
|---|---|
| `--out DIR` | 素材输出目录，默认 `wallpaper/assets` |
| `--jobs N` | 立绘阶段的并行进程数。默认取「CPU 核数 − 1」「内存 ÷ 3 GB」和 8 里最小的那个 |
| `--only a,b` | 只跑这几个阶段，例如 `--only bgm,catalog` |
| `--gamedata DIR` | 用自己准备的游戏数据表目录，不下载 |
| `--work DIR` | 工作目录（元数据、缓存、日志），默认 `export/.work` |
| `--redo` | 全部重新导出 |
| `--no-vendor` | 不调用 `tools/get_vendor.py` |

### 续做和更新

- 每个阶段都会跳过已经导出的内容。中途关掉了，再运行同一条命令会接着做。
- 客户端更新后再运行，会发现版本变了，自动全部重新导出。
- 只是想补上新时装，也可以直接再跑一遍。

### 耗时

在 AMD Ryzen 9 9950X（16 核）、8 个进程的机器上，完整导出用了约 16 分钟：

| 阶段 | 用时 |
|---|---|
| 首次扫描素材包索引 | 约 3 分钟（同一客户端版本只做一次） |
| `illust`（1421 项，8 进程） | 4.3 分钟 |
| `dyn`（101 项，8 进程） | 1.6 分钟 |
| `bg`（35 项） | 1.4 分钟 |
| `thumbs` | 5.9 分钟 |
| `fonts`、`bgm`、`catalog` | 不到 1 分钟 |

第一次运行会先扫描一遍客户端所有素材包的文件头，建立索引，需要几分钟；以后同一个客户端版本会直接用缓存。

## 离线

如果不想让脚本联网：

- 游戏数据表：从 ArknightsGameData 的 `zh_CN/gamedata/excel/` 下载 `skin_table.json`、`character_table.json`、`audio_data.json`、`display_meta_table.json`，可以再加上 `data_version.txt`，放进一个目录，用 `--gamedata` 指过去。数据表的版本最好和客户端一致。
- 脚本库：加上 `--no-vendor`，按仓库根目录 README 的说明自己放进 `wallpaper/vendor/`。

## 常见问题

**提示 `not an Arknights PC client`**
`--client` 填的目录不对。要填里面有 `Arknights_Data` 的那一层。

**日志里有 `SKIP`**
游戏数据表里有，但这个客户端里找不到的内容，会跳过，不算失败。常见原因：

- 数据表比客户端新，新时装的素材还没下载。先启动游戏更新，再运行一次。
- 少数条目本来就没有立绘。

**日志里有 `ERROR`**
这一项导出失败，其他内容不受影响，壁纸照常能用，只是缺这一项。详细信息在 `export/.work/logs/<阶段>.log`。

**内存不够、电脑很卡**
用 `--jobs 1` 或 `--jobs 2` 减少并行进程数。

**下载游戏数据表失败**
按上面「离线」一节手动下载。

**导出很慢**
杀毒软件实时扫描会明显拖慢读写。可以把客户端目录、仓库目录临时加入排除项。

## 输出

- `wallpaper/assets/`：壁纸读取的全部素材和 `catalog.json`，格式见 `docs/FORMAT.md`。
- `export/.work/`：
  - `meta/`：每一项的元数据，`catalog` 阶段由它合成 `catalog.json`；
  - `cache/`：素材包索引；
  - `gamedata/`：下载的游戏数据表；
  - `logs/`：各阶段日志，`summary.json` 记录每个阶段的用时和出错数。

## 许可

- 和仓库整体一样，使用 GPL-3.0-or-later（见根目录 `LICENSE`）。
- `fx.py` 改编自 [Stronghold-Protocol](https://github.com/Stardust-minus/Stronghold-Protocol) 的 `tools/fx.py`（GPL-3.0-or-later）。
- `aklz4.py` 是 BSD-3-Clause，算法来自 [isHarryh/Ark-Unpacker](https://github.com/isHarryh/Ark-Unpacker)，全文见 `LICENSE-Ark-Unpacker.txt`。
- `vendor-fsb5/vorbis_headers.py` 是 MIT，来自 [HearthSim/python-fsb5](https://github.com/HearthSim/python-fsb5)，全文见 `vendor-fsb5/LICENSE`。脚本只把它当数据读取，不会执行。
