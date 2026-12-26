# EasyNet

面向飞牛 fnOS 的 mihomo 控制台：一个容器内运行 mihomo 内核与零依赖的 Node.js 管理服务，用订阅管理出站线路，并通过 Web 界面实时查看流量、延迟与运行模式。首次启动使用初始密码登录，必须先设置自己的管理密码才能进入控制台。

![EasyNet 控制台概览](docs/screenshots/desktop-overview.png)

## 界面

界面以 [opencode.ai](https://opencode.ai/) 和 [OpenCode Mobile](https://opencode.ai/mobile) 为设计参考，使用近黑背景、细描边、高对比度单色控件与紧凑的终端式数据排版：

- **概览**：实时上下行速率、活动连接、当前延迟、90 秒流量曲线、代理模式与当前出口。
- **节点**：选择当前出口、测试单个节点延迟或测试全部节点。
- **订阅**：添加、更新和移除 mihomo 订阅，保留完整地址与服务端隔离。
- **设置**：切换规则代理 / 虚拟网卡模式，修改管理密码，查看核心与会话信息。

桌面端使用固定侧栏；小屏改为顶部导航与抽屉，操作按钮和大号数据完整保留。界面字体随仓库分发，不依赖外部 CDN。

## 快速开始

需要 Docker Compose，以及 fnOS 上的 Docker 管理权限。

```bash
cp .env.example .env
```

至少把 `.env` 中的 `MIHOMO_API_SECRET` 换成随机内部密钥，可使用 `openssl rand -base64 36` 生成。保持 `APP_PASSWORD` 留空即使用初始密码 `admin`。然后启动：

```bash
docker compose up -d --build
docker compose logs -f easynet
```

打开 `http://<fnOS 地址>:8080`，用初始密码 `admin` 登录。首次登录会直接进入改密页面；新密码至少 8 个字符，保存成功后旧会话失效，再进入控制台。应用状态、密码摘要与生成的 mihomo 配置保存在 `./config`。

## 端口与模式

| 端口 | 暴露范围 | 用途 |
| --- | --- | --- |
| `8080` | 主机 | EasyNet Web 控制台与登录会话 |
| `7890` | 主机 | mihomo 混合代理入口，支持 HTTP 与 SOCKS5 |
| `9097` | 仅容器内部 | Web 服务调用 mihomo 的内部控制器 |
| `1053` | 仅容器内部 | mihomo DNS |

- **规则代理（Proxy）**：按规则通过 `7890` 混合端口提供服务；应用需主动将代理指向 `http://<fnOS 地址>:7890` 或 `socks5://<fnOS 地址>:7890`。
- **虚拟网卡（TUN）**：由 mihomo 在 fnOS 网络命名空间中创建虚拟网卡接管本机流量。Compose 使用 `network_mode: host`，传入 `/dev/net/tun` 并授予 `NET_ADMIN`、`NET_RAW`；切换失败时恢复原模式。局域网、RFC1918 私网、Tailscale 与 Docker 网段保留直连，方便维持管理入口。
- **主机要求**：fnOS 需要已加载 TUN 设备并开启 IPv4 转发；本机内核默认 `net.ipv4.ip_forward = 1`。`8080` 与 `7890` 在宿主网络直接监听，无需额外端口映射。
- **x86-64 兼容性**：镜像使用 mihomo 官方 `amd64-compatible` 构建，覆盖不具备 x86-64-v3 指令集的老款飞牛硬件。
- **构建网络**：默认使用 Debian 官方 APT 源与 GitHub Releases。若构建时下载缓慢，可在 `.env` 设置 `APT_MIRROR=http://mirrors.aliyun.com/debian`，以及 `MIHOMO_DOWNLOAD_BASE` 为你信任的、目录结构相同的 mihomo 发布镜像根地址，然后重新 `docker compose build`。基础镜像拉取仍由 Docker 守护进程配置决定。

## 配置

主要环境变量见 [.env.example](.env.example)。`SESSION_SECRET` 可固定登录会话签名密钥；留空时会在每次容器重启后使旧会话失效。

- `APP_PASSWORD` 只在尚无凭据文件时作为初始密码，留空默认为 `admin`。首次登录必须在界面改密；之后在“设置 → 账户”验证当前密码并修改。密码仅以带随机盐的 scrypt 摘要保存在 `/config/easynet-auth.json`（权限 `0600`），不会回传浏览器；后续修改 `APP_PASSWORD` 不会覆盖已修改的密码。全新部署如需自定义初始密码，可在首次启动前设置该变量，仍会强制改密。
- 忘记管理密码时，停止容器、删除 `./config/easynet-auth.json` 后重新启动，即恢复用 `admin` 登录并强制改密。此操作会重置管理凭据，已有订阅和节点配置保留。
- 修改 `MIHOMO_API_SECRET` 后更新 `.env` 并重建/重启容器。
- 订阅 URL 仅保存在服务端状态与配置中，列表仅返回名称、域名、节点数与更新时间。
- `./config` 挂载到容器 `/config`，包含 `config.yaml`、`easynet-state.json`、`easynet-auth.json` 及 mihomo 订阅缓存。

## 项目结构

```text
fnos-easynet/
├── Dockerfile                    # mihomo + Node.js 运行镜像
├── docker-compose.yml            # fnOS 部署示例
├── package.json                  # 无第三方依赖，Node.js 内置测试
├── scripts/
│   ├── bootstrap-config.mjs      # 生成初始 mihomo 配置
│   ├── docker-entrypoint.sh      # 启动并监督两个进程
│   └── wait-for-core.mjs         # 等待核心 API 可用
├── src/
│   ├── server.js                 # HTTP 与静态资源服务
│   ├── http.js                   # API、登录限速与安全响应头
│   ├── app-service.js            # 订阅、节点、代理模式编排
│   ├── mihomo-client.js          # mihomo 控制器 API 客户端
│   ├── traffic-hub.js            # 内核流量流汇聚与同源 SSE 分发
│   ├── profile.js                # 配置生成与校验
│   ├── password-store.js         # 初始密码、加盐摘要、改密与会话版本
│   ├── state-store.js            # 原子持久化状态
│   └── errors.js
├── tests/                        # Node.js 内置测试
├── docs/screenshots/             # 桌面与移动界面截图
└── web/
    ├── index.html                # 应用壳、SVG 图标与确认对话框
    ├── favicon.svg
    ├── fonts/                    # 本地界面字体
    └── assets/
        ├── console.css           # OpenCode 风格响应式设计系统
        ├── app.js                # 路由、模板与前端状态
        ├── api.js                # 认证与 API 封装
        ├── charts.js             # 实时流量画布
        └── format.js             # 数值与时间格式化
```

## 验证

```bash
npm run check
npm test
```

本地预览需要 Node.js 22、可用的 mihomo 内核及测试配置。自动化测试覆盖配置生成、订阅与节点生命周期、模式切换及失败回滚、登录限速与同源校验、静态资源边界、真实本地 SSE 上游与客户端的流量汇聚；界面通过真实浏览器在桌面与 390 / 320 像素宽度下验收。

### 真实 fnOS 环境

本项目已在局域网的一台真实 fnOS 主机上完成 Docker 构建、部署与端到端验证（2026-12-26）：旧款 x86-64 CPU 运行官方 `mihomo v1.19.35 compatible` 构建；订阅加载出 72 个节点；Web 控制台经真实浏览器登录，桌面与 390px 移动端四页可用；规则代理与 TUN 均实际转发 HTTPS，TUN 同时承接 fnOS 宿主进程与容器内进程的透明出站。记录见 [真实环境验证](docs/verification.md)。

## 说明

EasyNet 是独立管理界面，不内置 metacubexd。mihomo 为其运行的核心，遵循各自的许可证；详见 [mihomo](https://github.com/MetaCubeX/mihomo)。

## License

MIT
