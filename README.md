# KiroQ v2

Windows 本地视频和图片管理工具。整理番剧、视频、图片和漫画，使用你自己的播放器和查看器。

## 快速开始

当前下载源码和开发均使用 [`v2/`](./v2/)。已发布的 Windows 安装包仍可在 [GitHub Releases](https://github.com/diohahaha/KiroQ/releases) 查看。

从源码启动：

```powershell
cd v2
npm ci
.\setup.bat
.\启动.bat
```

`setup.bat` 准备 ffmpeg/ffprobe；如系统已安装，也可使用现有工具。开发用 `npm run dev`，构建用 `npm run build`，项目检查用 `npm test` 和 `npm run typecheck`。已准备打包所需工具时，运行 `npm run dist` 生成 Windows 包。

## 功能

- **视频库**：列表和宫格、搜索筛选、缩略图、时长、已看记录、Bangumi 元数据。从 KiroQ 使用已配置的 PotPlayer，或通过可识别的 Windows 默认 PotPlayer 关联启动时，可统计已确认的实际播放时间；暂停、未确认的会话和旧片长不计。
- **图片与漫画库**：图片、ZIP/CBZ/7Z/RAR、EPUB/PDF/MOBI 等文件；按资源类型选择外置阅读器，图片与压缩包可继续使用 Honeyview。文件夹漫画可显示上次从 KiroQ 打开的文件，并继续打开；外部查看器内的翻页不回传。
- **封面与界面**：压缩包封面限流、视频缩略图缓存，支持标签、排序、自定义主题和背景。PDF 封面需要 Poppler 的 `pdftoppm`；缺少工具时使用默认图标。

## 本地数据

观看记录、图片库与窗口配置保存在本机，不需要联网保存。文件位于 Electron 用户数据目录，通常在 `%APPDATA%\KiroQ`。缩略图缓存可重新生成。迁移或重装前请备份原数据；如有旧版 `%USERPROFILE%\.kiroq_data.json`，当前版仍可识别并迁移可用记录。

## 免责声明

本软件按"原样"提供，不提供任何明示或暗示的担保。使用本软件即表示您同意：

- **数据风险**：数据存储在本地 JSON 文件，建议定期备份。开发者对任何数据丢失或损坏不承担责任。
- **外部服务**：数据抓取依赖第三方 API（如 Bangumi），可用性由服务提供方决定，与开发者无关。
- **版权声明**：本软件仅管理本地文件，不提供、不存储、不分发任何受版权保护的内容。用户对自己硬盘上的文件负责。
- **使用限制**：仅供个人学习和研究使用。

## 许可

MIT
