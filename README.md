# Token Island

本地优先的 AI Coding Agent Token 用量追踪工具：macOS 灵动岛实时显示今日消耗，可选云端服务生成个人数据看板与 GitHub README 徽章、名片和图表。

[中文官网与交互演示](https://tokens.zhuwenq.cc/zh/) · [English](https://tokens.zhuwenq.cc/) · [下载 macOS 版](https://github.com/Leonezz/token-island/releases/latest)

[![ci](https://github.com/Leonezz/token-island/actions/workflows/ci.yml/badge.svg)](https://github.com/Leonezz/token-island/actions/workflows/ci.yml)
![Node >= 22.5](https://img.shields.io/badge/node-%E2%89%A522.5-3c873a?logo=node.js&logoColor=white)
![Platform: macOS 13+](https://img.shields.io/badge/platform-macOS%2013%2B-lightgrey?logo=apple)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
[![project tokens](https://tokens.zhuwenq.cc/u/leonezz/badge.svg?project=leonezz/token-island&metric=tokens&label=built%20with&theme=auto)](https://tokens.zhuwenq.cc/u/leonezz?project=leonezz/token-island#embed-project)
[![author tokens](https://tokens.zhuwenq.cc/u/leonezz/badge.svg?metric=tokens&label=author%20tokens&theme=auto)](https://tokens.zhuwenq.cc/u/leonezz)

<p align="left">
  <img src="docs/badges/tokens.svg" height="24" alt="tokens">
  <img src="docs/badges/cost.svg" height="24" alt="est. spend">
  <img src="docs/badges/streak.svg" height="24" alt="streak">
  <img src="docs/badges/messages.svg" height="24" alt="agent turns">
  <img src="docs/badges/day.svg" height="24" alt="today">
  <img src="docs/badges/model.svg" height="24" alt="top model">
  <img src="docs/badges/status.svg" height="24" alt="status">
</p>

<table>
  <tr>
    <td width="50%"><img src="docs/badges/card.svg" alt="Profile Card"></td>
    <td width="50%"><img src="docs/badges/chart-line.svg" alt="30-Day Line Chart"></td>
  </tr>
  <tr>
    <td><img src="docs/badges/chart-heatmap.svg" alt="Activity Heatmap"></td>
    <td><img src="docs/badges/chart-models.svg" alt="Top Models Chart"></td>
  </tr>
</table>

---

## 核心功能

- **多 Agent 统一统计**：自动增量解析本地 **Claude Code**、**OpenAI Codex**、**OpenCode**、**DeepSeek Harness** 和 **Google Antigravity** 日志，汇总输入、缓存读/写、输出、推理 Token 及按公开价目表估算的花费。
- **隔离目录自动发现**：支持 Orca 的 Codex、Claude Code、OpenCode 和 Antigravity 独立账号或会话目录，也支持 T3 Code 的 Antigravity 目录。用量按底层 Agent 归类，多个目录中的同一条记录只计一次。
- **macOS 原生交互式灵动岛**：平时完全隐身于顶部刘海传感器区域（零遮挡、无 Dock 图标、不抢焦点），移入或点击即无缝贴顶展开；支持**点击 14 天柱状图聚焦任意单日数据**、切换 **Models / Agent Apps / Projects** 三大维度，并可**点击任意条目展开底层 Token 拆分与关联子明细**。
- **Local / Remote 双模式与自动保活**：在 `Preferences`（`⌘,`）中可随时配置服务端 URL 并切换 **Local / Remote** 模式；选择 **Local** 时由 `TokenIsland.app` 自动拉起并守护保活内置的本地 Collector 服务，选择 **Remote** 时可直接拉取远端 Cloud 或 Collector 数据。
- **隐私本地优先 + 可选云端徽章**：原始会话日志与代码路径永远留在本地；可选部署 **Cloudflare Workers + D1** 或 **Node + SQLite** 云端，生成公开看板（`/u/:user`）与 GitHub README 矢量 SVG（`badge.svg` / `card.svg` / `chart.svg`）。

---

## 安装与本机使用

**运行环境**：`macOS 13+`，推荐 Node.js `22.15+`（如 `brew install node`）。使用 DeepSeek Harness 时，请安装 `zstd` 以完整读取多帧日志。

### 方式 A：下载安装包（推荐）

前往 [GitHub Releases](https://github.com/Leonezz/token-island/releases) 下载最新 `TokenIsland-<version>-universal.dmg`，拖入 `/Applications` 打开即可（默认 Local 模式会自动拉起并保活本地采集服务）。

### 方式 B：从源码构建安装

```bash
git clone https://github.com/Leonezz/token-island.git
cd token-island
pnpm install
bash apps/island-macos/scripts/install.sh
```

> 卸载开机自启项可执行 `node bin/tokenisland.mjs uninstall`（保留 `~/.token-island` 历史数据）。

### 3. 手动运行 / 打包 DMG（按需）

```bash
# 在前台单独运行本地采集器（首次自动回填最近 30 天记录）
node bin/tokenisland.mjs collect --foreground

# 查看采集器运行状态
node bin/tokenisland.mjs status

# 单独编译 macOS 灵动岛 App 或打包 DMG
pnpm island:build
bash apps/island-macos/scripts/package-dmg.sh

# 使用内置演示数据预览灵动岛
apps/island-macos/build/TokenIsland.app/Contents/MacOS/TokenIsland --demo
```

---

## 云端部署与 GitHub README 嵌入（可选）

### 1. 启动或部署云端服务

如需开启 **GitHub 一键登录**，在 [GitHub Developer Settings → OAuth Apps](https://github.com/settings/developers) 新建 OAuth App，勾选 **Enable Device Flow**，将 `Client ID` 配置为环境变量 `GITHUB_CLIENT_ID`（无需 Client Secret）。

- **Cloudflare Workers + D1（生产推荐）**：详见 [apps/cloud/DEPLOY-CLOUDFLARE.md](apps/cloud/DEPLOY-CLOUDFLARE.md)
  ```bash
  wrangler d1 create token-island-cloud        # 将 database_id 填入 apps/cloud/wrangler.toml
  wrangler d1 migrations apply token-island-cloud --remote
  # 在 apps/cloud/wrangler.toml 的 [vars] 中填入 GITHUB_CLIENT_ID = "Iv..."
  pnpm --filter @token-island/cloud worker:deploy
  ```
- **Node + SQLite（本地或 Docker 自托管）**：详见 [apps/cloud/DEPLOY.md](apps/cloud/DEPLOY.md)
  ```bash
  GITHUB_CLIENT_ID=<你的ClientID> node bin/tokenisland.mjs cloud start
  ```

### 2. 登录绑定设备并同步（支持多台 Mac 累加不覆盖）

- **macOS 客户端（可选）**：打开 `Preferences`（`⌘,`），填入 Cloud Server URL，点击 **Sign in with GitHub**。登录即开启云同步，上传的每日汇总包含模型和项目名称。每台设备的独立凭证保存在 macOS 钥匙串。**新账号默认 Public**，可在偏好设置中改为 `Unlisted`（仅 SVG 可凭链接查看）或 `Private`（仅本人）。只在本机使用时无需登录。
- **CLI 登录 / 自建免 OAuth 注册**：
  ```bash
  # GitHub OAuth Device Flow 登录
  node bin/tokenisland.mjs login --cloud <云端地址>

  # 或在未配置 GitHub OAuth 的自建实例上直接注册
  node bin/tokenisland.mjs register --cloud <云端地址> --username <你的用户名>

  # 手动触发同步（Collector 运行时默认每 15 分钟自动增量同步）
  node bin/tokenisland.mjs sync
  ```

同步后访问 `<云端地址>/u/<你的用户名>` 即可打开个人看板并复制嵌入代码（本地模式下直接点击菜单栏 **Open Local Dashboard** 即可在 `http://127.0.0.1:47118/` 查看完整本地看板）。

### 3. 嵌入 GitHub README

**方式 A：公网服务实时 URL**（支持 `theme=auto|dark|light`）

```markdown
[![tokens](https://your-domain.example/u/your-name/badge.svg?metric=tokens&theme=auto)](https://your-domain.example/u/your-name)
[![cost](https://your-domain.example/u/your-name/badge.svg?metric=cost&theme=auto)](https://your-domain.example/u/your-name)
[![card](https://your-domain.example/u/your-name/card.svg?theme=auto)](https://your-domain.example/u/your-name)
```

**方式 B：导出静态 SVG 提交到仓库**（无需公网服务器）

```bash
node bin/tokenisland.mjs export --cloud http://127.0.0.1:47117 --user <你的用户名> --out docs/badges --days 30
```

| 路由 | 主要查询参数 |
| :--- | :--- |
| `/u/:user/badge.svg` | `metric=tokens\|cost\|streak\|messages\|day\|model\|status`、`days=1..365`、`label=<自定义>`、`style=flat\|flat-square`、`theme=auto\|dark\|light` |
| `/u/:user/chart.svg` | `type=line\|bar\|heatmap\|models`、`days=7..365`、`width`、`height`、`theme=auto\|dark\|light` |
| `/u/:user/card.svg` | `width=420..800`（默认 `520`）、`theme=auto\|dark\|light` |
| `/u/:user` | `?theme=dark\|light\|auto`（公开数据看板） |

---

## 配置与常用命令

配置文件位于 `~/.token-island/config.json`（所有字段均可省略）：

```json
{
  "port": 47118,
  "timezone": "auto",
  "backfillDays": 30,
  "scanIntervalMs": 2000,
  "sources": { "claude": true, "codex": true, "opencode": true, "dsh": true, "antigravity": true },
  "prices": [
    { "match": "my-custom-model", "input": 0.5, "output": 1.5 }
  ],
  "cloud": {
    "enabled": true,
    "url": "https://your-domain.example",
    "username": "your-name",
    "apiKey": "ti_...",
    "autoSync": true,
    "intervalMinutes": 15
  }
}
```

默认扫描 `~/.claude`、`~/.codex`、`~/.local/share/opencode`、`~/.dsh` 和 `~/.gemini/antigravity*`。macOS 上还会自动检查 `~/Library/Application Support/orca`。Orca 使用自定义数据目录时，可为采集器设置环境变量 `ORCA_USER_DATA_PATH`，填入该目录的绝对路径。手动设置某个 Agent 的路径（例如 `paths.codex`）会将该 Agent 的采集范围限定在指定目录。

常用 CLI 命令（`node bin/tokenisland.mjs <command>`）：

| 命令 | 说明 |
| :--- | :--- |
| `install` / `uninstall` | 安装 / 卸载 macOS 灵动岛 App 与 Collector 开机自启项 |
| `collect [--foreground] [--once] [--demo]` | 启动本地日志增量采集服务 |
| `status` / `doctor` | 查看本地服务状态 / 环境与资源体检 |
| `register` / `sync` | 注册云端账号 / 手动推送每日聚合数据 |
| `export` | 导出全套静态 SVG 徽章、名片与图表 |
| `cloud start` / `cloud dev` / `cloud deploy` | 运行 Node 云端 / 本地 Worker 调试 / 部署 Cloudflare Worker |

---

## License

[MIT](LICENSE)
