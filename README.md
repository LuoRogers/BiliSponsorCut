<div align="center">

# BiliSponsorCut

**基于本地 WebGPU FP16 推理的 B 站商单（`sponsor`）检测与跳过扩展**

使用 **Chrome Manifest V3 + `onnxruntime-web`** 在浏览器端本地运行推理流水线：
**`mmbert-small-v8-pruned`（或超轻量 `mmbert-tiny-v7-pruned`）商单检测** + **可选 `SenseVoiceSmall` / `tinyasr` 无字幕兜底**

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![WebGPU](https://img.shields.io/badge/Inference-WebGPU%20FP16-22C55E)
![Local Inference](https://img.shields.io/badge/Inference-Local--Only-38BDF8)
![License](https://img.shields.io/badge/Code%20License-MITNC--1.0-A78BFA)
[![CI](https://github.com/LuoRogers/BiliSponsorCut/actions/workflows/ci.yml/badge.svg)](https://github.com/LuoRogers/BiliSponsorCut/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/LuoRogers/BiliSponsorCut)](https://github.com/LuoRogers/BiliSponsorCut/releases)

</div>

---

## 项目定位

本扩展旨在探索**不依赖第三方标注 API / 中心化推理后端**的客户端商单跳过方案。模型推理、分词与概率缓存全部在浏览器本地完成；视频元数据、字幕与音频流仍由浏览器直接向 B 站官方接口请求，与正常播放行为一致。

| 维度 | 传统众包后端方案 | 本扩展（Local-First） |
| --- | --- | --- |
| **新发布 / 冷门视频** | 依赖人工投稿，通常存在滞后 | 只要具备字幕或可拉取音频流即可本地检测 |
| **无字幕视频** | 人工可看画面标注；纯字幕检测方案无法处理 | 可选启用本地 WebGPU `SenseVoiceSmall` 转写兜底 |
| **第三方服务器依赖** | 依赖标注/推理 API 可用性 | **无第三方后端依赖**（仅直连 B 站获取媒体资源） |
| **隐私与账号** | 视具体服务而定 | 不向第三方上传字幕、音频、观看历史或账号信息 |
| **阈值与灵敏度** | 多为服务端固定片段 | 本地按行缓存概率，调整预设 `< 1 ms` 重算片段 |
| **检测类别范围** | 通常包含多种跳过类别 | 仅针对 **`sponsor`（商单/恰饭）**，排除 `selfpromo` / `interaction` |

---

## 处理流程

```mermaid
flowchart LR
    A["B 站播放页\n(Content Script)"] --> B{"获取中文字幕\n(zh-CN / ai-zh)"}
    B -->|有字幕| D["mmbert-small-v5-pruned\nWebGPU FP16 (152.6 MiB)"]
    B -->|无字幕且已导入 ASR| C["直取音频流\n(DNR 补齐 Referer/Origin)"]
    C --> C1["纯 TS Kaldi FBank\n+ LFR(7,6) + CMVN"]
    C1 --> C2["SenseVoiceSmall FP16\n~15s 分块 WebGPU 推理"]
    C2 --> D
    D --> E["Bidirectional Max-Margin\n跨窗口拼接"]
    E --> F["IndexedDB\n行级概率缓存"]
    F --> G["进度条高亮 / 自动跳过\n+ 4s 撤销 Toast"]
```

---

## 核心特性

- **双模型本地 WebGPU FP16 推理**
  - **主检测模型（旗舰 `22L`）**：`mmbert-small-v8-pruned`（基于 `jhu-clsp/mmBERT-small`，经 `BAAI/bge-m3` + `mmBERT-v5` + `RoBERTa-large-v6` 三架构软标签蒸馏及无损 BPE 词表裁剪 `256,000 → 97,522`，原生 `eager` FP16 权重 **`160.1 MB`** + 分词器 **`4.68 MB`**）。
  - **可选轻量模型（极速 `6L`）**：[`mmbert-tiny-v7-pruned`](https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-tiny)（层数砍至 6 层，原生 `eager` FP16 仅 **`98.35 MB`**、`INT8` 仅 **`60.44 MB`**，速度 **`3.2×`**）。
- **双引擎无字幕 ASR 兜底**：
  - **`SenseVoiceSmall` FP16（WebGPU）**：`448.4 MiB`，纯 TypeScript 实现 Kaldi 80 维 FBank + LFR(7,6) + CMVN + CTC 解码，约 `15s` 静音切分，速度极快（~111× 实时）、中文精度高。
  - **`tinyasr`（WASM 多线程 CPU）**：[`dkaraush/tinyasr`](https://github.com/dkaraush/tinyasr) INT4 Zipformer，仅 **`35.5 MiB`（`zh.tzf.gz`）+ `1.85 MiB`（`silero_vad.onnx.gz`）**，内置 `tinyasr-mt-relaxed.wasm` 线程池（支持 `SharedArrayBuffer` 多线程与单线程自动降级），**零 GPU 争抢、内存极低**；在设置中支持 `自动 (优先 WebGPU)` / `SenseVoice (WebGPU)` / `tinyasr (WASM)` 切换。
- **实时检测进度条**：Popup「当前视频」卡片在检测进行中实时显示百分比与当前阶段/分块数（如 `tinyasr 42/139` / `SenseVoice 12/35`），完成后自动收起。
- **GPU 调度与内存管理**
  - ASR 分块间让出 `50 ms`，`mmBERT` 多窗口间让出 `20 ms`，降低与视频硬解的 GPU 队列竞争。
  - `mmBERT` 闲置 **2 分钟**、`SenseVoiceSmall` 闲置 **1 分钟**自动调用 `session.release()`；Popup 提供加载状态展示与手动 **「释放内存」** 按钮。
- **零重推调参（行级概率缓存）**
  - IndexedDB 按 `(bvid, cid, modelVersion)` 存储每行 `[start, end, prob]`。
  - 切换灵敏度预设（均衡 **`0.75`** / 稳健 **`0.85`** / 严谨 **`0.93`**）仅在内存中重新合并区间，不触发重复推理。
- **播放页交互与稳定性处理**
  - 进度条绿色高亮、默认自动跳过 + **4 秒撤销 Toast**，可切换为「仅提示手动跳过」。
  - 支持多商单段连续跳过、`seeked` 监听与段尾边界保护。
  - 每次切视频均校验 B 站 `view` API 并维护请求序号，避免 SPA 无刷新切页导致 `cid`/字幕错位。
  - 通过 `declarativeNetRequest`（`public/rules.json`）为部分 B 站音频 CDN 节点补齐 `Referer` / `Origin`，减少 `HTTP 403`。
- **Popup 状态面板与内嵌设置视图**
  - 展示当前字幕来源（`zh-CN` / `ai-zh` / `asr-sv` / `asr-tiny`）、实时进度条、命中片段列表（点击可跳转预览）、各阶段耗时与分桶调用统计，以及纯本地累计统计。
  - 点击右上角「设置」可在 Popup 内原地切换至进阶参数视图（`ASR 引擎`、跳过结束偏移、自定义后处理阈值、GPU 让片与闲置卸载时长等）。

---

## 实测基准

### 0. 最新多代模型大样本对比（`1,446` 视频 / `1,205` 段广告，RTX 3060 同脚本 FP16）

评测条件：`VAL (1,001v, 975 段广告)` + `TEST (445v, 230 段广告, 233 个纯负视频)`，全部使用原生 `eager` FP16；滞回双阈值（Hysteresis）参数**仅在 `VAL` 上调优**，再原封不动盲测 `TEST @VAL`。

| 模型 | 层数 | `FP16` / `INT8` | `1,446v` 耗时 | `VAL` 最佳 `sF1` (高/低/间隔) | `TEST @VAL` 盲测 `sF1` | `ALL (1,446v)` `sF1` | `ALL` 纯负误报 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`mmbert-small-v8-pruned`** *(主力 `main`)* | `22L` | `160.1 / 120.1 MB` | `143.4s` | **`0.9690`** (`0.80/0.60/18s`) | **`0.9128`** | **`0.9585`** | `5 / 269` |
| `mmbert-small-v7-pruned` *(Tag)* | `22L` | `160.1 / 120.1 MB` | `146.2s` | `0.9684` (`0.90/0.70/18s`) | `0.9050` | `0.9566` (`0.9576` 最佳) | **`3 / 269`** |
| `mmbert-small-v5-pruned` *(Tag)* | `22L` | `160.1 / 120.1 MB` | `144.0s` | `0.9679` (`0.90/0.50/18s`) | `0.9045` | `0.9562` | `4 / 269` |
| **`mmbert-tiny-v7-pruned`** *(轻量 `main`)* | **`6L`** | **`98.35 / 60.44 MB`** | **`44.8s`** | **`0.9559`** (`0.85/0.40/18s`) | `0.9087` | **`0.9470`** | `5 / 269` |
| `mmbert-tiny-v8-pruned` *(Tag)* | **`6L`** | **`98.35 / 60.44 MB`** | **`44.6s`** | `0.9523` (`0.85/0.50/18s`) | `0.9107` | `0.9444` (`0.9458` 最佳) | `6 / 269` |

### 1. 商单检测模型（445 个冻结未见测试视频，历史单阈值基准）

评测条件：同一份冻结测试集（`212` 个含商单视频 / `233` 个无商单标注视频，共 `230` 个商单片段），`onnxruntime-gpu`，`batch_size = 16`，`CUDAExecutionProvider`，按序列长度排序分批；各项指标取各模型在验证网格（`thr / merge_gap / min_dur`）上的最优 `sF1` 配置。

| 模型 | 权重 + 分词器体积 | 吞吐 (`vid/s`) | 均耗时 | 参数 (`thr/gap/dur`) | `sF1` (`IoU≥0.5`) | `sP` / `sR` | `IoU≥0.8` F1 | 表面无广误杀* | 误切时长占比† |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`mmbert-small-v5-pruned` FP16** | `152.6 + 4.46 MiB` | `16.77` | `59.6 ms` | `0.75 / 8 / 8` | `0.8943` | `90.62%` / `88.26%` | `0.8158` | `6 / 233` | `0.241%` |
| 社区 `wrinkle1146` FP16 | `268.9 + 32.8 MiB` | `16.40` | `61.0 ms` | `0.80 / 8 / 8` | `0.8932` | `89.52%` / `89.13%` | `0.8061` | `9 / 233` | `0.433%` |
| `roberta-large-v4` FP16 *(330M)* | `619.5 + 0.4 MiB` | `4.86` | `205.7 ms` | `0.75 / 10 / 10` | `0.9035` | `91.15%` / `89.57%` | `0.8289` | `8 / 233` | `0.415%` |

- *注：对上述 `233` 个标注为无商单的测试视频进行人工抽检，发现至少 `5~6` 个视频实际存在未标注的商业推广片段；在该批抽检案例中，`mmbert-small-v5-pruned` 命中 `4` 个。因此该列数字代表**相对标注集的表面误报数**，不应直接等同于真实误报率或宣称为零误报。*
- *† 误切时长占比 = 预测片段中未与真实标注片段重叠的秒数 ÷ 测试集总非广告秒数。*
- **INT8 量化一致性抽检**（从测试集分层抽取 `30` 正 + `30` 负共 `60` 视频，统一 `0.80 / 8 / 8`）：
  - `mmbert-small-v5-pruned` FP32（RTX 3060）：`sP = 93.75%`, `sR = 93.75%`, `sF1 = 0.9375`, `neg_fp = 1/30`
  - `mmbert-small-v5-pruned` INT8（`114.5 MiB`，CPU 8 线程 `3.61 s/vid`）：`sP = 93.94%`, `sR = 96.88%`, `sF1 = 0.9538`, `neg_fp = 1/30`
  - *（由于样本量较小，此处仅用于验证选择性 INT8 量化未出现精度崩盘，不与上方 445 视频全量指标直接横向比较。）*
- **严谨档参考**（445 视频，`0.93 / 8 / 8`）：`mmbert-small-v5-pruned` FP16 为 `sP = 92.38%`, `sR = 84.35%`, `sF1 = 0.8818`, `neg_fp = 4/233`, 误切时长占比 `0.074%`。
- **浏览器端单视频参考耗时**：`mmBERT` 分词通常 `< 15 ms`，WebGPU 推理（`batch_size = 1` + 分桶 + 窗口让片）约 `100~800 ms`，实际耗时随设备显卡与视频长度变化。

### 2. 无字幕 ASR 兜底（`SenseVoiceSmall` FP16，WebGPU）

| 测试样本 | 统计口径 | 音频拉取 | 解码 | ASR 推理 | `mmBERT` 推理 | 说明 |
| --- | --- | :---: | :---: | :---: | :---: | --- |
| 8m32s B 站视频（35 块） | 独立 WebGPU POC | — | `~1.3 s` | `4.83 s` | — | **仅计 ASR 推理**：RTF ≈ `0.009`（约 111× 实时），未含拉取/解码/让片 |
| 8m32s B 站视频（35 块） | 扩展内端到端（含 `50ms` 块间让片） | `~0.4 s` | `~2.0 s` | `~9.3 s` | `~0.45 s` | 产出约 160 行带时间戳字幕 |
| 17m 长视频（68 块） | 扩展内端到端（含 `50ms` 块间让片） | — | — | `~19.6 s` | `~0.8 s` | 实际耗时受音频时长、分块数与 GPU 负载影响 |

### 3. 轻量无字幕 ASR 兜底（`tinyasr`，WASM CPU）

| 测试样本 | 线程模式 | 下载体积 | 解压权重 | ASR 耗时 | `mmBERT` 耗时 | 说明 |
| --- | :---: | :---: | :---: | :---: | :---: | --- |
| 11.5m B 站视频（139 块） | 单线程 (`tinyasr-relaxed.wasm`) | `37.4 MiB` | `47.5 MiB` | `78.5 s` | `671 ms` | 产出 230 行字幕，命中 `04:51 → 05:37`（`99.5%`） |
| 11.5m B 站视频（139 块） | **多线程 (`tinyasr-mt-relaxed.wasm`)** | `37.4 MiB` | `47.5 MiB` | **`20.6 s`** | `701 ms` | 提速 **3.8×**，纯 CPU **0 GPU 占用**，精准命中同段 |

---

## 使用方法（完整步骤）

### 0. 准备工作
- **浏览器**：较新版本的 **Chrome** 或 **Edge**（需支持 WebGPU 与 `shader-f16` 特性；安装后打开扩展图标，右上角徽章显示正常即代表可用）。
- **构建环境**（如自行从源码构建）：Node.js `>= 20`。

### 1. 安装扩展（两种方式任选其一）

#### 方式 A：直接下载现成安装包（推荐，免构建）
1. 前往 [GitHub Releases](https://github.com/LuoRogers/BiliSponsorCut/releases) 下载最新版本的 **`BiliSponsorCut-vX.Y.Z.zip`**。
2. 将 zip **解压到一个固定文件夹**（之后不要删除该文件夹）。
3. 在浏览器地址栏打开 `chrome://extensions`（Edge 打开 `edge://extensions`）。
4. 打开右上角的 **开发者模式** 开关。
5. 点击左上角 **加载已解压的扩展程序**，选择刚才解压出来的文件夹。
6. 建议点一下浏览器右上角的拼图图标，把 **BiliSponsorCut** 固定到工具栏，方便随时打开查看状态。

#### 方式 B：从源码自行构建（需 Node.js `>= 20`）

```bash
git clone https://github.com/LuoRogers/BiliSponsorCut.git
cd BiliSponsorCut
npm install
npm run typecheck
npm run build
```

构建完成后，产物位于 `dist/`，再按上面步骤 3~6 加载 `dist` 文件夹即可。

> 可选：运行 JS 与 Python `tokenizers` 的逐位对拍脚本（需本机安装 Python 及 `tokenizers >= 0.21`）：
> ```bash
> npm run verify:tokenizer
> ```

### 2. 下载并导入模型（只需做一次）

扩展本身不包含大模型权重，首次使用需要把模型导入到浏览器本地存储（OPFS）。**导入一次即可永久保存**，之后每次打开浏览器都不用重新下载。

#### A. 必需：商单检测主模型（从下面选一个，**直接复制链接粘贴即可**）

##### 1. 先选你要哪个模型：

| 模型 | 特点 | 下载体积（`FP16`） | 适合谁 | `1,446v` 综合 F1 | 纯负误报 |
| --- | --- | :---: | --- | :---: | :---: |
| **`mmbert-small-v8-pruned`** ⭐ **默认推荐** | 综合最强、最稳，三架构大模型蒸馏 | `160.1 MB` | 绝大多数桌面用户（独显/主流核显） | **`0.9585`** | `5 / 269` |
| **`mmbert-small-v7-pruned`** | 纯负样本误报最低，更不容易误跳正片 | `160.1 MB` | 最怕误跳正片的稳健用户 | `0.9576` | **`3 / 269`** |
| **`mmbert-tiny-v7-pruned`** ⚡ **极速轻量** | **速度快 `3.2 倍`、体积小 40%** | **`98.35 MB`** | 老电脑 / 核显 / 网速慢 / 追求秒开 | `0.9470` | `5 / 269` |
| **`mmbert-tiny-v8-pruned`** | 6 层轻量版，盲测召回略高 | **`98.35 MB`** | 想尝鲜轻量版的桌面用户 | `0.9458` | `4 / 269` |
| **`mmbert-small-v5-pruned`** | 上一代旧版（保留兼容） | `160.1 MB` | 仅需复现旧版结果时使用 | `0.9565` | `4 / 269` |

##### 2. 直接复制对应的完整目录链接（填进扩展 → 高级 →「主模型目录 URL」）：

- **`mmbert-small-v8-pruned`（默认推荐，最强）**
  - 国际直连：
    ```text
    https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-small/resolve/main
    ```
  - 国内镜像：
    ```text
    https://hf-mirror.com/LuoRogers/bilisponsorcut-mmbert-small/resolve/main
    ```

- **`mmbert-small-v7-pruned`（极低误报）**
  - 国际直连：
    ```text
    https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-small/resolve/v7-pruned
    ```
  - 国内镜像：
    ```text
    https://hf-mirror.com/LuoRogers/bilisponsorcut-mmbert-small/resolve/v7-pruned
    ```

- **`mmbert-tiny-v7-pruned`（极速轻量，推荐 6 层）**
  - 国际直连：
    ```text
    https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-tiny/resolve/main
    ```
  - 国内镜像：
    ```text
    https://hf-mirror.com/LuoRogers/bilisponsorcut-mmbert-tiny/resolve/main
    ```

- **`mmbert-tiny-v8-pruned`（6 层备选）**
  - 国际直连：
    ```text
    https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-tiny/resolve/tiny-v8-pruned
    ```
  - 国内镜像：
    ```text
    https://hf-mirror.com/LuoRogers/bilisponsorcut-mmbert-tiny/resolve/tiny-v8-pruned
    ```

- **`mmbert-small-v5-pruned`（上一代旧版）**
  - 国际直连：
    ```text
    https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-small/resolve/v5-pruned
    ```
  - 国内镜像：
    ```text
    https://hf-mirror.com/LuoRogers/bilisponsorcut-mmbert-small/resolve/v5-pruned
    ```

##### 3. 导入步骤（二选一）：

- **方式一：在扩展里一键下载（最简单，推荐）**
  1. 点击工具栏的 **BiliSponsorCut** 图标打开面板。
  2. 在「模型」卡片底部点击展开 **「高级」**。
  3. 把上面选好的**任意一条完整链接**粘贴进 **「主模型目录 URL」** 输入框。
  4. 点击右侧 **「下载」**，等待进度条走到 `100%`。

- **方式二：先手动下载，再本地导入（网络不稳时使用）**
  1. 打开仓库网页下载 `onnx/model.fp16.onnx` 和 `tokenizer.json` 这 2 个文件（`small` 仓：[`bilisponsorcut-mmbert-small`](https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-small)；`tiny` 仓：[`bilisponsorcut-mmbert-tiny`](https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-tiny)）。
  2. > ⚠️ 仓库里的 `model.fp32.onnx` 和 `model.int8.onnx` 是给其他端（基准参考 / Android / CPU WASM）准备的，**浏览器扩展只用 `model.fp16.onnx`，不要下错。**
  3. 点击扩展图标 → 展开 **「高级」** → 分别点 **「模型」** 选 `model.fp16.onnx`、点 **「词表」** 选 `tokenizer.json`。

完成后，「模型」卡片里的 **主模型** 状态不再显示 `—` / `未导入`，即代表导入成功。

#### B. 可选：无字幕 ASR 兜底模型（`SenseVoiceSmall` FP16，约 `448 MiB`）

**大多数有官方字幕或 B 站 AI 字幕的视频不需要这个模型**；只有当你经常看完全没有字幕的视频、想让本地显卡直接听音转写时才需要导入。

- **去哪里下载**：由于官方 `FunAudioLLM/SenseVoiceSmall` / ModelScope `iic/SenseVoiceSmall` 仅提供 PyTorch 原版权重，不包含浏览器 WebGPU 所需的 FP16 ONNX 与 `cmvn.json`，本项目额外提供了按 `sherpa-onnx` 导出布局转换的重打包仓库：[`LuoRogers/sensevoice-small-webgpu-fp16`](https://huggingface.co/LuoRogers/sensevoice-small-webgpu-fp16)（*国内网络可将网址中的 `huggingface.co` 替换为 `hf-mirror.com`。本仓库仅作格式转换便利分发，遵循上游 FunASR / SenseVoice 模型许可*）。
- **需要这 3 个文件**：
  | 文件名 | 大小 | 导入按钮（展开「高级」→ `ASR`） |
  | --- | :---: | --- |
  | `model.fp16.onnx` | `448.4 MiB` | **「模型」** |
  | `tokens.txt` | `308 KiB` | **「tokens」** |
  | `cmvn.json` | `12 KiB` | **「cmvn」** |
- **导入方式**（扩展默认不预填 ASR 地址，按需手动填写即可）：
  - **方式一：URL 一键下载（推荐）**：展开 **「高级」** → 找到 `ASR` 区域 → 在 **「ASR 目录 URL」** 手动粘贴：
    ```text
    https://huggingface.co/LuoRogers/sensevoice-small-webgpu-fp16/resolve/main
    ```
    *（国内网络可改为 `https://hf-mirror.com/LuoRogers/sensevoice-small-webgpu-fp16/resolve/main`）* → 点击右侧 **「下载」**。
  - **方式二：手动本地导入**：先下载上面 3 个文件到电脑 → 展开 **「高级」** → 找到 `ASR` 区域 → 分别点击 **「模型」**、**「tokens」**、**「cmvn」** 选择对应文件。

#### B2. 可选：轻量无字幕 ASR 兜底模型（`tinyasr` WASM CPU，仅 `37.4 MiB`）

如果你没有独显、不想让 `SenseVoiceSmall` 占 GPU 或觉得 `448 MiB` 太大，推荐导入 **`tinyasr`**（纯 CPU 多线程 WASM，**0 GPU 占用**，压缩下载仅 **`37.4 MiB`**；上游来自 [`dkaraush/tinyasr`](https://github.com/dkaraush/tinyasr)）：

- **仓库**：[`LuoRogers/tinyasr-zh-wasm`](https://huggingface.co/LuoRogers/tinyasr-zh-wasm)（包含 `zh.tzf.gz` `35.52 MiB` 与 `silero_vad.onnx.gz` `1.85 MiB`）
- **一键下载 URL（展开「高级」→ `tinyasr` 目录 URL，直接复制粘贴）**：
  - 国际直连：
    ```text
    https://huggingface.co/LuoRogers/tinyasr-zh-wasm/resolve/main
    ```
  - 国内镜像：
    ```text
    https://hf-mirror.com/LuoRogers/tinyasr-zh-wasm/resolve/main
    ```
- **手动本地导入**：下载 `zh.tzf.gz` 和 `silero_vad.onnx.gz` → 展开 **「高级」** → 在 `tinyasr` 区域分别点对应按钮选择文件。

#### C. 整合包 `.zip` 导入（如果手头有打包好的整合包）

面板主界面的 **「导入整合包 (.zip)」** 按钮和 **「整合包 .zip URL」** 输入框支持一次性流式导入主模型（及可选的 ASR 模型），仅兼容 `bsb-model-pack` 清单格式的 `.zip` 包。

> 本地导入通过 Popup 同源直写 OPFS 完成，不经 `chrome.runtime.sendMessage` 传输大文件二进制，因此导入几百 MB 的模型也不会卡爆内存。

### 3. 开始使用

1. 打开任意 B 站视频播放页（已打开的页面刷新一次即可）。
2. 扩展会自动获取字幕并在本地推理，识别到商单后会在进度条上用**绿色片段**高亮。
3. 默认情况下播放到商单段会自动跳过，并在画面上弹出 **4 秒「撤销」提示**；如果想确认后再跳，把面板里的 **「自动跳过」** 关掉即可（仅高亮并提示手动跳过）。

**常用开关与按钮说明：**
- **启用检测**：总开关，关闭后不再自动识别。
- **自动跳过**：控制是自动跳过还是仅高亮提示。
- **ASR 兜底**：遇到无字幕视频时是否启用本地 `SenseVoiceSmall` 转写（需先完成上面 B 步骤导入 ASR 模型）。
- **灵敏度（滞回双阈值）**：
  - **均衡（默认，`0.80 / 0.70`）**：高阈值防误报、低阈值保边界，综合表现最佳。
  - **稳健（`0.90 / 0.50`）**：更保守一些，进一步减少误判。
  - **严谨（`0.95 / 0.50`）**：宁漏勿误，尽量避免误跳正片。
  - *注：切换后立即生效，不会重新跑模型；不同模型的最甜阈值见对应 HF 仓库 `bsc_config.json`。*
- **重检**：手动对当前视频重新推理一次。
- **释放**：立刻释放显存/内存中的模型（不点也会自动回收：主模型闲置 2 分钟、ASR 模型闲置 1 分钟）。
- **清缓存**：清空本地保存的视频行级概率缓存（不会删模型，放心点）。

### 4. 常见问题

- **点击「下载」一直失败或卡住怎么办？**
  1. 确认网络能否访问 `huggingface.co`；国内网络可将 URL 中的 `huggingface.co` 改为 `hf-mirror.com`。
  2. 下载超时或中断时，可直接改用 **方式二（手动本地导入）**。
- **主模型状态显示已导入，但检测报错 / 没反应？**
  - 检查是否误导入了 `model.fp32.onnx` 或 `model.int8.onnx`（浏览器端只支持 `model.fp16.onnx`），以及 `tokenizer.json` 是否来自同一仓库（不要混用旧版未裁剪词表）。点「高级」里的 **「清除」** 后重新导入即可。
- **无字幕视频没有触发转写？**
  - 确认面板里 **「ASR 兜底」** 开关已打开，且 **「ASR」** 状态不是 `未导入`。
- **提示不支持 WebGPU 或 `shader-f16`？**
  - 请升级 Chrome / Edge 到较新版本，并在 `chrome://gpu` 确认硬件加速与 WebGPU 已开启；部分老旧集显或核显可能暂不支持 `shader-f16`（自动 WASM INT8 回退已在路线图中）。

---

## 推理契约与开发备忘

复用 `mmbert-small-v5-pruned` 模型时请保持以下参数与预处理一致（机器可读定义见模型仓 `postprocess.json`）：

1. **特殊 Token ID**：必须使用 tokenizer 映射 **`cls_id = 2 (<bos>)`**、**`sep_id = 1 (<eos>)`**、**`pad_id = 0 (<pad>)`**；请勿使用 `config.json` 中的 `cls_token_id: 1`。
2. **输入格式**：标题前缀 `"标题:" + title.trim().slice(0, 48)`（最多 `64` tokens）；正文相邻字幕行之间插入 **`sep_id (1)`**（`cue_id = -1`），而非 `\n`。
3. **WebGPU 固定分桶**：`batch_size = 1`，序列长度向上补齐至 `[256, 512, 768, 1024]`，减少动态长度引发的着色器管线重编译。
4. **MV3 Offscreen 限制**：Offscreen Document 中 `chrome.storage` 不可用，仅可通过 `chrome.runtime` 通信；模型更新时间取自 OPFS `file.lastModified`。
5. **SenseVoiceSmall 预处理**：输入采样需缩放至 `[-32768, 32767]`（`normalize_samples = 0`），并使用源自 ONNX metadata 的 `cmvn.json` 参数归一化；长音频须按约 `15s` 分块推理。

---

## 已知限制

- 当前版本要求浏览器与 GPU 支持 **WebGPU `shader-f16`**；不支持该特性的设备暂未接入自动回退。
- 模型主要在中文 B 站字幕（官方/AI 字幕与 ASR 转写）上训练，虽保留基础英文/日文字符集与词表，但非中文视频的泛化能力未经大规模量化评测。
- 商单边界精度受字幕切句粒度与众包标注噪声影响，偶有 1~3 秒提前或延后误差。
- 音频流无 `backupUrls` 多节点自动重试，个别 CDN 异常时可能需刷新重试。

---

## 项目结构

```text
extension/
├── public/
│   ├── manifest.json           # MV3 清单（wasm-unsafe-eval + declarativeNetRequest + COOP/COEP）
│   ├── rules.json              # B 站音频 CDN 防盗链 Referer/Origin 规则
│   └── tinyasr/                # tinyasr 预编译 WASM（MT/ST）与静态 Worker / Helper
├── scripts/
│   └── verify_tokenizer.mjs    # JS / Python 分词器逐位对拍脚本
├── src/
│   ├── shared/                 # 常量、类型、滑窗/拼接协议、storage 与 IndexedDB 缓存
│   ├── offscreen/              # OPFS 存储、分词器、mmBERT 引擎与消息路由
│   │   └── asr/                # SenseVoiceSmall (WebGPU) + tinyasr (WASM) 双引擎
│   ├── background/             # MV3 Service Worker 生命周期管理
│   ├── content/                # B 站 API 封装、进度条高亮、多段跳过与撤销 Toast
│   └── popup/                  # 仪表盘、模型管理、流式导入与设置
├── offscreen.html
├── popup.html
├── vite.config.ts
└── vite.content.config.ts
```

---

## 隐私、数据来源与许可说明

- **隐私**：本扩展不收集、不向第三方服务器上传字幕、音频、观看历史或任何用户身份信息；浏览器直连 B 站 API 的行为仅用于获取当前播放视频的元数据、字幕或音频流。
- **不分发内容**：本仓库不包含、不分发任何 B 站字幕原文或原始训练数据集。
- **组件与上游协议边界**：
  - **本扩展源码**：采用 **`MITNC-1.0`**（`LicenseRef-MITNC-1.0`，见仓库根目录 [`LICENSE`](./LICENSE)）；该协议属于 source-available，非 OSI 认证的标准开源协议。
  - **主模型基座**：[`jhu-clsp/mmBERT-small`](https://huggingface.co/jhu-clsp/mmBERT-small)（MIT）。
  - **训练标注来源**：历史公共 SponsorBlock / BilibiliSponsorBlock 标注库（CC BY-NC-SA 4.0，非商用、署名、相同方式共享）。
  - **可选 ASR 底座**：[`FunAudioLLM/SenseVoiceSmall`](https://github.com/FunAudioLLM/SenseVoice)（遵循其上游 FunASR 模型许可协议，本仓库不包含其权重）。
- **免责声明**：本项目仅用于个人本地观看辅助，不作为内容审核、合规判断或对任何创作者作定性评价的依据。

---

## 鸣谢

感谢以下项目、平台与工具为 **BiliSponsorCut** 提供的数据、模型、算力与工程支持：

### 数据与标注来源
- **原 BilibiliSponsorBlock / SponsorBlock 公共历史标注库**（`CC BY-NC-SA 4.0`）—— 感谢所有早期无偿贡献标注的社区观众
- **B 站官方 / AI 字幕** —— 仅用于模型训练，字幕著作权归各创作者所有，本项目不予分发
- **CNB（Cloud Native Build）** —— 批量无字幕视频音频 ASR 转写支持
- **DeepSeek**、**智谱 GLM（GLM-5.3-Flash）** 与 **Dots API** —— 辅助争议片段核校与数据清洗

### 模型基座与开源参考
- [`jhu-clsp/mmBERT-small`](https://huggingface.co/jhu-clsp/mmBERT-small)（MIT）—— 端侧主检测模型基座
- [`BAAI/bge-m3`](https://huggingface.co/BAAI/bge-m3)（MIT）—— 三架构蒸馏中的长上下文（1024）异构教师模型基座
- [`hfl/chinese-roberta-wwm-ext-large`](https://huggingface.co/hfl/chinese-roberta-wwm-ext-large)（Apache-2.0）—— 蒸馏中的中文教师模型基座
- [`FunAudioLLM/SenseVoiceSmall`](https://github.com/FunAudioLLM/SenseVoice) —— 可选浏览器端 WebGPU 高精无字幕 ASR 兜底模型
- [`dkaraush/tinyasr`](https://github.com/dkaraush/tinyasr)（Telegram 开源）—— 可选浏览器端轻量多线程 WASM 无字幕 ASR 兜底引擎与 INT4 Zipformer 中文模型
- [`wrinkle1146/BSB-Subtitle-Sponsor-Detector`](https://huggingface.co/wrinkle1146/BSB-Subtitle-Sponsor-Detector)（MIT）—— 评测基准对照，以及 ModernBERT 端侧拼接与选择性量化思路参考

### 推理与工程工具链
- **ONNX Runtime / `onnxruntime-web`** —— 跨端 WebGPU / WASM / INT8 推理引擎
- **Hugging Face `transformers`、`transformers.js` 与 `tokenizers`** —— 训练、蒸馏及浏览器端 BPE 分词支持
- **PyTorch / Vite / TypeScript** —— 模型训练与扩展构建工具链

### 算力支持
- **Google Colab**（A100 / L4 / T4）—— 模型微调、双老师知识蒸馏与原生 FP16 ONNX 导出
- **CNB（Cloud Native Build）** —— 大规模音频 ASR 批处理算力

### 开发与代码辅助
- **Google Gemini** & **Antigravity** —— 数据管线、蒸馏/词表裁剪脚本、浏览器扩展开发与工程文档整理

---

## 版本管理与 CI/CD

本项目采用 [SemVer](https://semver.org/lang/zh-CN/) 版本规范（变更记录见 [`CHANGELOG.md`](./CHANGELOG.md)）：

- **CI（`.github/workflows/ci.yml`）**：每次推送到 `main` 或发起 PR 时自动执行 `version:check`、`typecheck` 与 `build`。
- **Release（`.github/workflows/release.yml`）**：推送 `vX.Y.Z` 标签后自动校验版本号一致性、打包 `BiliSponsorCut-vX.Y.Z.zip` 与 `.sha256` 校验文件并发布 GitHub Release。
- **本地发版流程**：
  ```bash
  npm run version:bump -- patch   # 也支持 minor / major / 指定版本号如 0.2.0
  # 更新 CHANGELOG.md 后提交并打标签：
  git add package.json package-lock.json public/manifest.json CHANGELOG.md
  git commit -m "chore(release): vX.Y.Z"
  git tag vX.Y.Z && git push origin main --tags
  ```

---

## 路线图

- [ ] 不支持 `shader-f16` / WebGPU 设备的 `model.int8.onnx`（`114.5 MiB`）WASM 自动回退
- [ ] `SenseVoiceSmall` 中文 CTC 输出头裁剪与体积优化
- [ ] 商单边界后处理细化与可选段尾缓冲
- [ ] 音频流 `backupUrls` 多 CDN 自动重试
- [ ] 收窄 `manifest.json` 远程下载域名至 `optional_host_permissions`
