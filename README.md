# EasyNet

面向飞牛 fnOS 的 mihomo 控制台：在同一个轻量容器中运行真实 mihomo 与零依赖 Node.js 控制面，用一个成熟的深色操作界面管理订阅、策略组、代理模式、实时流量、透明出口诊断与本地分流。不是演示面板：所有核心状态经 mihomo 控制器获取，配置写入后真实重载，失败可回滚。

![EasyNet 运行总览](docs/screenshots/desktop-overview.png)

> 文档截图采集自隔离的本地演示实例，使用示例订阅、保留文档网段的 IP 与样例诊断数据。它们展示界面与信息结构，不代表任何真实用户线路、公网地址或第三方服务的实时状态。真实 fnOS 验收记录见 [docs/verification.md](docs/verification.md)。

## 核心能力

| 模块 | 已实现能力 |
| --- | --- |
| **运行总览** | 90 秒真实上下行速率曲线（SSE 实时流）、活跃连接、最近实测延迟、当前线路、系统代理/TUN 模式、订阅流量进度与到期日；全球 / 中国地图切换，显示当前选中节点。 |
| **节点与策略** | 读取当前已激活订阅的节点，本地旗帜与协议标识，搜索与可用性过滤；单节点和全量测速，**所有延迟统一用毫秒显示**；真实读取并切换 `Selector` 策略组，支持“节点选择”“自动选择”“故障转移”等常见结构，失败保留原因。 |
| **订阅管理** | 添加、刷新、删除多条订阅；**同一时刻仅启用一条订阅**，切换走真实配置重载并保留回退；显示域名（不回传订阅地址或凭据）、节点数、更新时间、已用/剩余流量与到期时间。 |
| **出口诊断** | 一键经当前混合代理出口查询出口 IP，聚合公开数据源，以透明规则给出 IP 纯净度参考分、机房/移动/代理信号与数据来源；一键并行检测 16 项国内外服务的 HTTP 可达性。 |
| **分流与 DNS** | mihomo 规则代理与 host-network TUN 两种真实模式；内置对 `fnnas.com`、`fnnas.cn`、`fnos.net` 及子域的国内 DoH 解析与 `DIRECT` 规则，保持飞牛官网、应用中心等入口按国内网络直达；私网、局域网、Tailscale、Docker 网段不接管。 |
| **账户与安全** | 首次启动初始密码 `admin`，首次登录必须改密后才开放业务 API；scrypt 加盐持久摘要、会话版本轮换、同源校验、安全响应头、错误限流；支持在设置页验证当前密码后主动修改。 |
| **轻量交付** | mihomo Go 数据面 + Node.js 22 内置 API 控制面 + 原生 ES Modules / Canvas / 离线 SVG 前端；无数据库、无打包器、无运行时 npm 依赖、无外部字体或 CDN 请求。 |

## 界面截图

### 桌面端 · 1600 × 1000

| 节点与策略组 | 订阅管理 |
| --- | --- |
| ![旗帜、策略组与毫秒测速](docs/screenshots/desktop-nodes.png) | ![订阅切换、流量与到期日](docs/screenshots/desktop-subscriptions.png) |
| **网络诊断** | **系统设置** |
| ![IP 信息、评分拆解与服务可达性](docs/screenshots/desktop-diagnostics.png) | ![模式切换与账户安全](docs/screenshots/desktop-settings.png) |

### 移动端 · 390 × 844

<p>
  <img src="docs/screenshots/mobile-overview.png" alt="移动端总览" width="260" />
  <img src="docs/screenshots/mobile-navigation.png" alt="移动端抽屉导航" width="260" />
  <img src="docs/screenshots/mobile-nodes.png" alt="移动端节点与测速" width="260" />
  <img src="docs/screenshots/mobile-diagnostics.png" alt="移动端网络诊断" width="260" />
</p>

设计取舍来自对本机 Clash Verge 能力与界面的审计，详见 [升级调研与设计决策](docs/research/upgrade-audit.md)。界面采用深墨蓝黑、低干扰细线、等宽数据指标、蓝/橙双通道流量、克制状态色；动效只用于状态反馈并尊重 `prefers-reduced-motion`。桌面使用固定侧栏，小屏使用顶栏、抽屉和触控友好控件，五页均无横向溢出。

## 发布与预构建镜像

正式版本发布在 [GitHub Releases](https://github.com/xiaoli0412/fnos-easynet/releases)。标签 `v*.*.*` 会触发 GitHub Actions：校验版本与 78 项测试、生成源码归档和 SHA-256 校验值、构建并推送 `linux/amd64` / `linux/arm64` 镜像，最后发布 Release 资产。

```bash
docker pull ghcr.io/xiaoli0412/fnos-easynet:2.1.0
# Compose 的默认本地镜像名；挂载卷中的密码摘要、订阅与状态保持不变
docker tag ghcr.io/xiaoli0412/fnos-easynet:2.1.0 fnos-easynet:local
docker compose up -d --no-build
```

`2.1.0` 是精确版本，`2.1` 接收同系列补丁，`latest` 指向最近一次稳定发布。发布资产与镜像均由同一标签提交生成；发布说明见 [v2.1.0 版本记录](docs/releases/v2.1.0.md)。

## 快速开始

需要 Docker 与 Docker Compose。目标机为飞牛 fnOS 或可运行 Linux 容器与 TUN 的同类 x86-64 主机。

```bash
cp .env.example .env
# 编辑 .env，至少设置一个随机 MIHOMO_API_SECRET
docker compose up -d --build
docker compose logs -f easynet
```

也可以使用 `openssl rand -base64 36` 生成 `MIHOMO_API_SECRET`。`APP_PASSWORD` 留空时初始管理密码为 `admin`。启动完成后打开 `http://<fnOS 地址>:8080`：

1. 输入初始密码 `admin`。
2. 首次登录后只显示强制改密页面，此时其它业务 API 与事件流均被隔离。
3. 设置至少 8 个字符且与初始密码不同的管理密码；成功后旧会话失效并进入概览。
4. 在“订阅管理”添加你的订阅（或配置其它 mihomo 订阅源），启用后即可在“节点与策略”测速与切换出口。

凭据文件的优先级高于环境变量：一旦完成首次改密，后续重启不会用 `APP_PASSWORD` 覆盖已保存的密码。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EASYNET_PORT` | `8080` | Web 控制台与 API 端口 |
| `EASYNET_CONFIG_DIR` | `/config` | 生成配置、状态、订阅缓存与凭据文件目录 |
| `EASYNET_MIXED_PORT` | `7890` | mihomo HTTP/SOCKS5 混合代理端口 |
| `MIHOMO_API_PORT` | `9097` | 仅本机回环的 mihomo 控制器端口 |
| `MIHOMO_DNS_PORT` | `1053` | 控制面 DNS 端口 |
| `MIHOMO_API_SECRET` | 必填 | 控制面访问 mihomo 控制器的 Bearer 密钥；修改后需重启 |
| `SESSION_SECRET` | 启动时生成 | Cookie HMAC 密钥；固定可跨重启保留会话，留空则重启后要求重新登录 |
| `APP_PASSWORD` | 空 | 仅在尚无凭据文件时使用的初始密码种子，留空等于 `admin`；首次登录后仍强制改密 |
| `EASYNET_AUTH_PATH` | `<配置目录>/easynet-auth.json` | 可选的自定义摘要存储位置 |
| `APT_MIRROR` | Debian 官方源 | 可选构建期 APT 镜像 |
| `MIHOMO_DOWNLOAD_BASE` | GitHub Releases | 可选构建期 mihomo 发布镜像根地址，目录结构需一致 |

完整示例见 [.env.example](.env.example)。`./config` 挂载到 `/config`，建议限制目录权限并纳入备份；它包含 `config.yaml`、`easynet-state.json`、`easynet-auth.json` 与订阅 provider 缓存。摘要文件权限为 `0600`，不含明文密码。

## 端口与工作模式

| 端口 | 范围 | 用途 |
| --- | --- | --- |
| `8080` | 主机 | Web 控制台与认证 API |
| `7890` | 主机 | mihomo 混合代理，支持 HTTP CONNECT 与 SOCKS5 |
| `9097` | 回环控制面 | mihomo REST 控制器，仅由管理服务调用 |
| `1053` | 控制面 DNS | mihomo DNS，默认 fake-ip；可将需要分流设备的 DNS 指到泄出的对应端口 |

- **系统代理（Proxy）**：不接管宿主路由。本机或局域网客户端显式指向 `http://<fnOS 地址>:7890` 或 `socks5://<fnOS 地址>:7890`，按规则与策略组转发。
- **虚拟网卡（TUN）**：Compose 使用 `network_mode: host`，传入 `/dev/net/tun` 并授予 `NET_ADMIN`、`NET_RAW`，mihomo 在 fnOS 的网络命名空间创建 `Meta` TUN 接管宿主与容器的流量。需内核开启 IPv4 转发。生成配置保留 `192.168.0.0/16`、`10.0.0.0/8`、`172.16.0.0/12`、`100.64.0.0/10` 私网与 Tailscale 直连，避免切断管理入口。切换模式真实重载核心，失败回滚到原模式。
- **飞牛域名直连**：配置内置 `fnnas.com`、`fnnas.cn`、`fnos.net` 的国内加密 DNS 策略与 `DOMAIN-SUFFIX … DIRECT`，覆盖官网、应用中心镜像与品牌下载域名。它是 EasyNet 自身的 DNS/规则设计，不表示本机 Clash Verge 原先存在同一特判；若你的代理配置还需要其它本地域名，按同样方式追加规则即可。

TUN 与 DNS 能否在目标机生效取决于权限、内核参数和网络环境；请保留 SSH/Web 管理通道并能回退模式。“规则分流 · 私网直连”是运行模式，不是平台认证或商业 VPN 承诺。

## 出口诊断：如何读结果

**IP 信息与评分**不是“黑名单查询”或风控机构的结论。应用通过 mihomo 的混合代理向 `ipwho.is` 与 `ip-api.com` 发 HTTPS 探测，得到真实出口 IP、地区、ASN、组织、时区与连接类型；两个来源均使用按出口 IP 核对的公开字段。基线 100 分，机房/托管标记 -35、其它非住宅连接类型 -10、代理标记 -30、移动标记不重复扣分、单源 -5、两源 IP 不一致 -15。界面展示每项信号与来源状态，因此分数是**可解释的参考**，不是对匿名性、欺诈或解锁能力的断言。

**服务可达性**包含国内 8 项（哔哩哔哩、抖音、小红书、淘宝、京东、网易云音乐、知乎、百度）与国际 8 项（GitHub、Google、YouTube、ChatGPT、Claude、Netflix、Disney+、Spotify）。控制面用自己的代理 CONNECT 客户端并行访问固定健康入口，记录真实毫秒耗时与状态：`reachable` 可达、`restricted` 受限、`unreachable` 不可达、`indeterminate` 未确认。单次 403/429/验证页、TLS 或超时错误会按保守规则归类，不把挑战页当作“已解锁”；也不验证账号登录、播放或下载内容。出口或目标服务波动都会改变结果，看板的时间戳与重试入口用于判断是否过期。

诊断使用独立受限的代理请求器，只允许公开诊断目标主机名，限制响应大小和超时，不读取订阅凭据；危险的自定义 URL 不在公开 API 接受范围内。

## 订阅、测速与状态语义

- 订阅激活是排他关系。新添加为空列表时首条自动启用；之后再添加不会抢占当前线。激活、刷新与删除会更新生成的 mihomo provider；重载失败回退旧配置。
- 节点列表来自当前启用订阅的可用 provider；旗帜优先取节点名中的地区标识，其次匹配城市、省份、国家中英文名；无法可靠识别的名称显示地球图标，而不是首字母。地图坐标是地域标识的近似定位，仅作展示。
- 测速通过 mihomo 的延迟接口经**节点自身**发起，单个失败只标记该节点，不伪造数值。全量测速保留顺序并统计成功/超时；超时来自真实网络或节点不可用，界面将失败和有效毫秒结果明确区分。
- 订阅流量与到期来自 mihomo 解析的 `subscription-userinfo`（上传、下载、总量、到期 Unix 时间）；缺失时显示“暂无套餐信息”。到期时间兼容 ISO 字符串、Unix 秒与毫秒时间戳，并转换到浏览器本地时区。

## API 摘要

除认证状态、登录与静态资源外，API 都要求有效会话；首次强制改密阶段只允许改密与退出。状态变更接口要求同源 JSON，会话 Cookie 为 `HttpOnly`、`SameSite=Lax`。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/auth/status`、`POST /api/auth/login`、`POST /api/auth/password`、`POST /api/auth/logout` | 认证状态、初始或已改密登录、强制/主动改密、退出 |
| `GET /api/health` | 无敏感信息的存活检查 |
| `GET /api/summary`、`GET /api/nodes`、`GET /api/groups` | 核心运行摘要、活跃订阅节点、真实策略组 |
| `POST /api/mode` | 切换 `proxy` / `tun`；状态变更与失败回滚 |
| `POST /api/proxy/select`、`POST /api/nodes/delay` | 切换可写 Selector 组/节点、单节点或全量真实测速 |
| `GET/POST /api/subscriptions`、`POST /api/subscriptions/:id/{activate,refresh}`、`DELETE /api/subscriptions/:id` | 订阅生命周期 |
| `GET /api/events` | 认证后的同源 SSE 流量事件，带历史采样 |
| `POST /api/diagnostics/ip`、`POST /api/diagnostics/services` | 真实出口信息/评分与 16 项服务可达性；同一诊断的并发请求合并 |

## 安全与运维

- 密码用 Node.js `scrypt`（N=16384, r=8, p=1）与随机盐生成摘要并原子写入，登录或改密失败不破坏原凭据。修改成功后会话版本递增，所有旧 Cookie 失效；会话密钥与 mihomo 密钥不进入浏览器静态资源。
- `APP_PASSWORD`、订阅完整 URL、mihomo 控制器密钥不显示在页面或公开 API。请勿把 `.env`、`config/`、浏览器截图或日志中的凭据提交到仓库。
- 忘记密码：停止容器，只移除配置目录中的 `easynet-auth.json`，再启动，即恢复初始 `admin` 并再次强制改密。订阅、模式与节点配置保留。此操作属于凭据重置，应仅在受控维护窗口执行。
- 管理界面默认监听主机 HTTP。若跨不可信网络访问，请在反向代理终止 TLS 并限制管理入口；`7890` 代理入口也应仅向需要的客户端开放。
- 升级前备份 `./config`；更新代码后 `docker compose up -d --build`。旧状态与旧 provider 缓存由服务加载归一化，已有凭据文件优先保留。

## 架构与项目结构

```text
浏览器（原生 ESM / Canvas / 离线 SVG）
          │ 同源 Cookie + JSON + SSE
Node.js 控制面 ── Bearer / loopback ── mihomo 控制器（Go）
  AppService / StateStore / PasswordStore       │
  TrafficHub / DiagnosticsService                ├─ 混合代理 7890
  Subscription providers / 原子配置生成            ├─ TUN（host namespace）
                                                   └─ DNS 1053
```

```text
fnos-easynet/
├── Dockerfile / docker-compose.yml   # 多阶段构建、旧 CPU 兼容 mihomo、host-network 权限
├── scripts/                          # 入口监督、初始配置、等待核心就绪
├── src/
│   ├── server.js / http.js           # 配置、静态资源、认证、API 路由与边界
│   ├── app-service.js / state-store.js / profile.js
│   │                                  # 订阅启用、策略组、测速、模式切换与可回滚配置
│   ├── mihomo-client.js / traffic-hub.js
│   ├── password-store.js             # scrypt 摘要、修订号与持久化
│   ├── diagnostics.js / diagnostics-service.js
│   │                                  # 受限代理探测、双源 IP 评分、服务可达性与去重
│   └── node-geo.js / errors.js
├── web/
│   ├── index.html / fonts/            # 壳、内联图标与本地字体
│   └── assets/
│       ├── app.js / api.js            # 五页交互、认证、状态与动作
│       ├── operator.css               # 工业控制台设计系统与响应式/减弱动效
│       ├── charts.js / format.js      # 流量画布与统一毫秒/流量/时间格式
│       └── geo.js / atlas.js / node-geo.js / flags/
│                                      # 离线世界/中国地图、定位与本地旗帜
├── tests/                             # node:test；无外部测试依赖
├── docs/                              # 真实验证、设计调研、第三方声明与截图
└── README.md
```

**为什么选择 Node.js 与原生前端**：已有 mihomo 承担高性能数据面，控制面主要做少量配置生成、REST、SSE 与代理探测；Node.js 内置 `http`、`fetch`、流、`crypto.scrypt` 足够完成，保持零运行时依赖、构建产物小、无需引入数据库或第二语言工具链。浏览器端使用原生模块、Canvas 与预投影 SVG，首次加载后无需请求第三方地图瓦片或字体，移动端仍保持紧凑。

## 测试与验证

```bash
npm run check
npm test
```

自动化套件通过 `node --test` 执行，当前 **78 项全部通过**，覆盖密码摘要与轮换、强制改密 API 隔离、认证限流、配置与 DNS 规则生成、纯函数兼容旧状态、订阅互斥激活/刷新/回滚/删除、策略组写权限、真实毫秒结果形态、订阅流量与 ISO/Unix 到期解析、SSE 汇聚、诊断双源评分与服务状态分类、代理 CONNECT 白名单、静态资源 CSP 与 SPA 路由、部署文件 LF/旧 CPU 兼容。`npm run check` 检查服务端与全部前端模块语法。

已在局域网真实 fnOS x86-64 主机上完成 Docker 构建与端到端验收：官方 `mihomo v1.19.35 compatible`、72 节点真实订阅、手机与桌面真实 Chromium、订阅/策略/模式切换、透明 TUN 出站、飞牛域名 DNS 直连、单点与全量毫秒测速、真实出口双源诊断及 16 项服务检测。验证数据、限制与复现方式见 [真实环境验证记录](docs/verification.md)。本仓库**没有提交应用商店**；“可上架的界面与文档就绪”不等于应用商店审核通过。

## 第三方与许可

界面的旗帜、图标、离线地图、字体均有明确许可与归属，详见 [第三方组件与素材](docs/third-party.md)。EasyNet 自身以 MIT License 发布。mihomo 是独立上游项目，遵循其自身许可证与使用条款；用户应使用有权访问的订阅与网络资源。
