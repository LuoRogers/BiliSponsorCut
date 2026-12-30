# Changelog

本项目版本号遵循 [Semantic Versioning (SemVer)](https://semver.org/lang/zh-CN/)。
推送 `vX.Y.Z` 标签将自动通过 GitHub Actions 构建并发布免构建扩展包 `BiliSponsorCut-vX.Y.Z.zip`。

## [0.3.0] - 2026-12-31

### Added
- 新增轻量 CPU 多线程 **`tinyasr`（WASM SIMD128 / Relaxed SIMD）** 作为无字幕 ASR 兜底引擎（模型 `zh.tzf.gz 35.5 MiB` + `silero_vad.onnx.gz 1.85 MiB` + 内置运行时 `~1.8 MiB`），零 GPU 占用、内存极低，并支持 `SharedArrayBuffer` 多线程加速（`tinyasr-mt-relaxed.wasm` → `tinyasr-mt.wasm` → 单线程自动降级）。
- 设置页新增 **`ASR 引擎`** 切换：`自动 (优先 WebGPU)` / `SenseVoice (WebGPU)` / `tinyasr (WASM)`；`自动` 模式下 WebGPU 不可用或未导入 `SenseVoiceSmall` 时自动兜底使用 `tinyasr`。
- 新增 **实时检测进度条**：Popup「当前视频」卡片在检测进行中实时推进百分比与阶段/分块数（`tinyasr X/N`、`SenseVoice X/N`、推理中），完成后自动隐藏。
- Popup 整合包解析器支持新角色 `tinyasr_model`、`tinyasr_vad`，独立 OPFS 目录管理与闲置自动卸载。
- `manifest.json` 启用 `cross_origin_opener_policy: same-origin` 与 `cross_origin_embedder_policy: require-corp` 以支持 MV3 Offscreen 多线程 `SharedArrayBuffer`。

### Fixed
- 修复无字幕 ASR 检测后副标题标签写死为 `asr-zh` 的问题，现会真实同步显示 **`asr-tiny`** 或 **`asr-sv`**。

## [0.2.0] - 2026-12-29

### Changed
- 后处理升级为 **双阈值 Hysteresis**（高阈值锚定真商单、低阈值向两侧延展覆盖长软广过渡句），零模型变更即可提升片段完整性并减少碎片切分与误报：
  - **均衡**：`hi 0.80 / lo 0.70 / gap 8s / dur 8s`（冻结 `445` 视频测试集 FP32 下 `sF1 = 0.9107`，较单阈值 `0.8998` 提升 `+0.0109`，误报 `17 → 14`）
  - **稳健**：`hi 0.90 / lo 0.50 / gap 12s / dur 8s`（`sP = 94.31%`，`neg_fp = 3/233`）
  - **严谨**：`hi 0.95 / lo 0.50 / gap 12s / dur 8s`（`sP = 94.71%`，`neg_fp = 3/233`）
- 自定义后处理开关开启时仍完全兼容单阈值模式。

## [0.1.0] - 2026-12-25

### Added
- 首个公开版本：Chrome Manifest V3 + `onnxruntime-web` 本地 WebGPU FP16 商单（`sponsor`）检测与自动跳过扩展。
- 支持 `mmbert-small-v5-pruned` FP16（`152.6 MiB` + `4.46 MiB` 词表）本地推理、IndexedDB 行级概率缓存与零重推灵敏度预设（均衡 `0.75` / 稳健 `0.85` / 严谨 `0.93`）。
- 支持可选 `SenseVoiceSmall` FP16（`448.4 MiB`）WebGPU ASR 无字幕兜底（纯 TypeScript Kaldi FBank + LFR + CMVN + CTC 解码）。
- 支持 OPFS 流式持久化存储、`.zip` 整合包导入、闲置自动释放内存与 `declarativeNetRequest` B 站音频 CDN 防盗链规则。
- 播放页进度条绿色高亮、自动跳过 + 4 秒撤销 Toast、多段商单跳过及 SPA 切页防错位校验。
- 新增 GitHub Actions CI/CD（自动类型检查、构建、版本一致性校验与 Tag 触发 Release 打包）。

### Fixed
- 支持识别 `huggingface.co`、`hf-mirror.com`、`hf.co` 及 `/resolve/` 目录布局，主模型下载遇 `HTTP 404` 时自动在 `/onnx/` 与根目录之间回退重试。
