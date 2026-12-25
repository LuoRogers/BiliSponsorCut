# Changelog

本项目版本号遵循 [Semantic Versioning (SemVer)](https://semver.org/lang/zh-CN/)。
推送 `vX.Y.Z` 标签将自动通过 GitHub Actions 构建并发布免构建扩展包 `BiliSponsorCut-vX.Y.Z.zip`。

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
