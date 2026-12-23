<div align="center">

# BiliSponsorCut

**基于本地 WebGPU FP16 推理的 B 站商单（`sponsor`）检测与跳过扩展**

使用 **Chrome Manifest V3 + `onnxruntime-web`** 在浏览器端本地运行推理流水线：
**`mmbert-small-v5-pruned` 商单检测** + **可选 `SenseVoiceSmall` WebGPU ASR 无字幕兜底**

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)
![WebGPU](https://img.shields.io/badge/Inference-WebGPU%20FP16-22C55E)
![Local Inference](https://img.shields.io/badge/Inference-Local--Only-38BDF8)
![License](https://img.shields.io/badge/Code%20License-MITNC--1.0-A78BFA)

</div>

---

## 项目定位

本扩展旨在探索**不依赖第三方标注 API / 中心化推理后端**的客户端商单跳过方案。模型推理、分词与概率缓存全部在浏览器本地完成；视频元数据、字幕与音频流仍由浏览器直接向 B 站官方接口请求，与正常播放行为一致。

| 维度 | 传统众包后端方案 | 本扩展（Local-First） |
| --- | --- | --- |
| **新发布 / 冷门视频** | 依赖人工投稿，通常存在滞后 | 只要具备字幕或可拉取音频流即可本地检测 |
| **无字幕视频** | 通常无法检测 | 可选启用本地 WebGPU `SenseVoiceSmall` 转写兜底 |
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
  - **主检测模型**：`mmbert-small-v5-pruned`（基于 `jhu-clsp/mmBERT-small`，140M 参数双向 ModernBERT 编码器，经双老师软标签蒸馏及 BPE 词表裁剪 `256,000 → 97,522`，原生 `eager` FP16 权重 `152.6 MiB` + 分词器 `4.46 MiB`）。
  - **可选无字幕 ASR 兜底**：`SenseVoiceSmall` FP16（`448.4 MiB`），纯 TypeScript 实现 Kaldi 80 维 FBank + LFR(7,6) + CMVN + CTC Greedy 解码与帧级时间戳切句，采用约 `15s` 静音切分以控制长序列注意力复杂度。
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
- **Popup 状态面板**
  - 展示当前字幕来源（`zh-CN` / `ai-zh` / `asr-zh`）、命中片段列表（点击可跳转预览）、各阶段耗时与分桶调用统计，以及纯本地累计统计（检测视频数、命中片段数、跳过次数、累计跳过时长）。

---

## 实测基准

### 1. 商单检测模型（445 个冻结未见测试视频，RTX 3060 同台）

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

---

## 快速开始

### 环境要求
- 支持 **WebGPU** 与 **`shader-f16`** 特性的 Chromium 内核浏览器（如较新版本 Chrome / Edge）
- Node.js `>= 20`

### 1. 构建

```bash
git clone https://github.com/LuoRogers/BiliSponsorCut.git
cd BiliSponsorCut
npm install
npm run typecheck
npm run build
```

产物位于 `extension/dist/`。

> 可选：运行 JS 与 Python `tokenizers` 的逐位对拍脚本（需本机安装 Python 及 `tokenizers >= 0.21`）：
> ```bash
> npm run verify:tokenizer
> ```

### 2. 加载扩展
1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 开启 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择 `extension/dist`。

### 3. 导入模型权重（OPFS 本地持久化）
打开扩展 Popup → **模型管理**，通过远程 URL 下载或点击本地文件按钮流式导入（导入一次后持久化于浏览器 OPFS，无需重复下载）：

- **主检测模型（[`LuoRogers/bilisponsorcut-mmbert-small`](https://huggingface.co/LuoRogers/bilisponsorcut-mmbert-small)，必需）**
  - `onnx/model.fp16.onnx`（`152.6 MiB`）
  - `tokenizer.json`（`4.46 MiB`）
- **ASR 兜底模型（`SenseVoiceSmall` FP16，可选）**
  - `model.fp16.onnx`（`448.4 MiB`）
  - `tokens.txt`
  - `cmvn.json`

> 本地导入通过 Popup 同源直写 OPFS 完成，不经 `chrome.runtime.sendMessage` 传输大文件二进制。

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
│   ├── manifest.json           # MV3 清单（wasm-unsafe-eval + declarativeNetRequest）
│   └── rules.json              # B 站音频 CDN 防盗链 Referer/Origin 规则
├── scripts/
│   └── verify_tokenizer.mjs    # JS / Python 分词器逐位对拍脚本
├── src/
│   ├── shared/                 # 常量、类型、滑窗/拼接协议、storage 与 IndexedDB 缓存
│   ├── offscreen/              # OPFS 存储、分词器、mmBERT 引擎与消息路由
│   │   └── asr/                # 纯 TS Kaldi FBank + CTC 解码 + SenseVoiceSmall 引擎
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
- **DeepSeek** 与 **智谱 GLM（GLM-5.3-Flash）** —— 辅助争议片段核校与数据清洗

### 模型基座与开源参考
- [`jhu-clsp/mmBERT-small`](https://huggingface.co/jhu-clsp/mmBERT-small)（MIT）—— 端侧主检测模型基座
- [`hfl/chinese-roberta-wwm-ext-large`](https://huggingface.co/hfl/chinese-roberta-wwm-ext-large)（Apache-2.0）—— 双老师蒸馏中的中文教师模型基座
- [`FunAudioLLM/SenseVoiceSmall`](https://github.com/FunAudioLLM/SenseVoice) —— 可选浏览器端无字幕 ASR 兜底模型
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

## 路线图

- [ ] 不支持 `shader-f16` / WebGPU 设备的 `model.int8.onnx`（`114.5 MiB`）WASM 自动回退
- [ ] `SenseVoiceSmall` 中文 CTC 输出头裁剪与体积优化
- [ ] 商单边界后处理细化与可选段尾缓冲
- [ ] 音频流 `backupUrls` 多 CDN 自动重试
- [ ] 收窄 `manifest.json` 远程下载域名至 `optional_host_permissions`
