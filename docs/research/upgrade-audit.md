# EasyNet 升级审计（产品 / 设计 / Clash 对标）

- 日期：2026-12-26（Asia/Shanghai）
- 审计员：Glyph Cluster（只读审计；未改业务代码/未提交 git/未改真实服务器）
- 产物：`docs/research/upgrade-audit.md`（本文件）
- 已加载设计/研究依据（先读实际文件）：`C:\Users\李昊桐\.claude\skills\emil-design-eng\SKILL.md`；`D:\workspaces\.reference\web-interface-guidelines.md`（与 raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md 拉取结果 SHA256 一致，已缓存同内容）。

## 1. 证据范围（脱敏）

- 代码/文档：`web/index.html`、`web/assets/{console.css,app.js,charts.js,format.js,api.js}`、`src/{http.js,app-service.js,profile.js,mihomo-client.js,diagnostics.js,state-store.js,server.js}`、`README.md`、`docker-compose.yml`、`docs/verification.md`、`docs/screenshots/{desktop-overview.png,mobile-overview.png}`（已 read_image）。
- 本机 Clash Verge（仅读相关目录；命令输出均做 URL/token/secret/uuid/server/password/host 脱敏）：`Get-ChildItem $env:APPDATA\io.github.clash-verge-rev.clash-verge-rev`、`profiles.yaml`（脱敏读取）、`profiles/*.yaml|*.pwup|*.xjvn|*.nrxk|*.adnh` 结构抽样、`clash-verge.yaml`/`verge.yaml`/`dns_config.yaml`/`config.yaml` 关键字段、`Select-String fnos|fnnas|flynas|feiniu`。
- 未执行：未 dump 全量配置/凭据；未展示订阅 URL、节点服务器、密码；未访问真实服务器。

## 2. 本机 Clash Verge 盘点

| 项 | 证据 | 结论 |
|---|---|---|
| 安装 | `C:\Program Files\Clash Verge`：`clash-verge.exe`(55,870,976B)、`verge-mihomo.exe`(61,208,576B)、`verge-mihomo-alpha.exe`(61,236,736B)、`frontend-contract.exe`、`uninstall.exe`；resources 含 `clash-verge-service*.exe`、`Country.mmdb`/`ASN.mmdb`/`geoip.dat`/`geosite.dat` | Clash Verge Rev 已安装，内置 mihomo/alpha 与 service 组件；文件名未暴露应用版本号（只读未见可证实版本字符串）。 |
| 数据目录 | `%APPDATA%\io.github.clash-verge-rev.clash-verge-rev`（FOUND，含 `profiles/`、`profiles.yaml`、`clash-verge.yaml`、`verge.yaml`、`dns_config.yaml`、`config.yaml`、geo db）；`%LOCALAPPDATA%\io.github.clash-verge-rev.clash-verge-rev`（FOUND，含 EBWebView/.cookies） | 主数据在 Roaming 目录；Local 为 WebView 缓存。 |
| 运行偏好（verge.yaml，安全字段） | `clash_core=verge-mihomo`，`enable_tun_mode=true`，`enable_system_proxy=false`，`enable_auto_launch=true`，`enable_dns_settings=true`，`auto_close_connection=true`，`enable_auto_delay_detection=true`，`default_latency_timeout=10000`，`proxy_layout_column=6`，`test_list` 存在，`traffic_graph=true`，`enable_memory_usage=true`，`enable_group_icon=true`，`hover_jump_navigator=true` | 用户习惯：规则/TUN 能力齐备、自动测延迟、按列布局代理卡、流量图/内存/组图标等可视能力开启。 |
| 运行时配置（clash-verge.yaml） | `mode=rule`，`mixed-port=7897`，`allow-lan=true`，`external-controller=127.0.0.1:9090`（secret 已脱敏），`tun` 块存在；DNS `enable=true` `enhanced-mode=fake-ip` `fake-ip-range=198.18.0.1/16`，default/proxy-server nameserver 为国内 DNS，fallback 含 1.1.1.1/8.8.8.8 + geoip CN/gfw 过滤 | 成熟客户端具备完整 DNS/TUN/控制器/规则运行时；EasyNet 只暴露了子集。 |

### 2.1 profiles.yaml 结构（脱敏）

证据：`profiles.yaml` 解析（9 remote / 1 local）。当前激活 `current: Re9nToziVN9y`。

| 名称(脱敏) | 类型 | active? | 选中组数 | 订阅元数据/选项证据 | 备注 |
|---|---:|:---:|---:|---|---|
| 吹雪云 | remote | 是 | 1（`吹雪云 -> 🇯🇵日本•移联02`） | extra(upload/download/total/expire)；`update_interval=1440`；allow_auto_update；merge/script/rules/proxies/groups 链 | 小而完整：25 proxies / 3 groups / 516 rules。 |
| 追云加速 | remote | 否 | 1 | extra 有；`update_interval=1440` | 仅记录结构，不含 URL。 |
| 赔钱 | remote | 否 | 6（`🚀节点选择`/`🤖AI网站`/`🐟漏网之鱼`/`🇯🇵日本节点`/`♻️自动选择`/`GLOBAL`） | extra 有；`update_interval=1440`；`with_proxy=true`；`danger_accept_invalid_certs=true` | 选中组覆盖业务分组（AI/漏网/地区/自动/GLOBAL），说明真实用户依赖“多组切换”。 |
| CF | remote | 否 | 1（`☑️ 手动切换`） | 无 extra；`update_interval=1440` | 结构最丰富（见 2.2）。 |
| qq测试 | local | 否 | 2（`PROXY`/`GLOBAL`） | 无 extra/interval | 本地配置也有组选择。 |
| fsllistyaml | remote | 否 | 1 | 无 extra/interval | 轻量订阅。 |
| PM-公益 | remote | 否 | 1 | 无 extra/interval | — |
| Basic-958739 | remote | 否 | 3（`主代理`/`TW自动选择`/`自动选择`） | extra 有；`update_interval=60` | 高频刷新；多选组。 |
| 柚子兔网络(1) | remote | 否 | 2 | extra 有；`update_interval=1440` | 同名订阅存在两条（文件不同）。 |
| 柚子兔网络(2) | remote | 否 | 2 | extra 有；`update_interval=1440` | 同名去重/标识是产品风险点。 |

### 2.2 组/规则/DNS 结构（抽样，脱敏）

| 样本 | 代理/组/规则证据 | 组类型与能力 | 价值 |
|---|---|---|---|
| 吹雪云（active, 34,716B） | proxies=25（全部 vless）；groups=3；rules=516；dns=yes；tun/proxy-providers/rule-providers=no | `select` 1、`url-test` 1（url+interval=86400）、`fallback` 1（url+interval=7200）；组名：订阅名/自动选择/故障转移 | EasyNet 当前模型勉强覆盖（固定三组名），但缺少订阅元信息展示/切换 UI。 |
| CF（1,177,801B） | groups=17；rules=yes；dns=yes；rule/proxy providers=no | `select` 14、`url-test` 1、`load-balance` 2；含手动切换/自动选择/地区负载均衡(🇭🇰/🇺🇲)/业务分组(YouTube/Netflix/国外媒体/Telegram/OpenAI/微软/苹果/Google FCM)/拦截/漏网之鱼；url-test 与 load-balance 带 url+interval | 证明真实需求包含“多组 + 业务分组 + 负载均衡 + 自动测速参数”。EasyNet 目前完全无法表达。 |
| Basic-958739（6,744B） | proxies~35（http/socks5/ss/vless 混合）；group=1 select（36成员）；rules~2 | 单 select 出口组；节点类型混合 | 说明节点类型/命名多样，不能靠首字母头像区分。 |
| 赔钱（518,120B） | profiles.yaml 选中 6 组；文件含 proxies/proxy-groups/rules/dns | 快速解析器未稳定提取（格式差异），但选中组已证实多组 | 不可声称“无组”；应按“复杂订阅”验收。 |

DNS/hosts（clash-verge.yaml / dns_config.yaml，脱敏）：fake-ip + domestic default-nameserver；`dns_config.yaml` nameserver 含 DoH（host 已脱敏）与 8.8.8.8；`proxy-server-nameserver` 含 DoH/DoT；fake-ip-filter 含 `*.lan/local/arpa`、时间/NTP、msft connect test 等；hosts 块为空。**fnOS 相关**：对 `clash-verge.yaml`、`verge.yaml`、`config.yaml`、`dns_config.yaml`、active profile 执行 `fnos|fnnas|flynas|feiniu` 搜索，**均无命中**（证据命令见 §1）。结论：本机 Clash Verge 未发现 fnOS 域名直连/DNS 特判；EasyNet 当前却硬编码 `fnnas.com/fnnas.cn` 直连+nameserver-policy（`src/profile.js:20-27,97-102,156-165`）——这是产品假设，不是本机 Clash 证据。

## 3. EasyNet 现状 vs 目标（差距矩阵）

| 能力 | EasyNet 现状（证据） | Clash Verge 证据 | 差距/优先级 |
|---|---|---|---|
| 订阅切换/激活 | 后端有 `activateSubscription`（`app-service.js:487`）且 HTTP 路由存在（`http.js:256-261 /api/subscriptions/:id/activate`）；state 有 `activeSubscriptionId`；但前端订阅卡无激活按钮/当前标记（`app.js:803-835` 仅刷新/删除）。`#activeSubscriptions` 仅返回 active 一个（`app-service.js:229-235`）。 | profiles.yaml 明确 `current` + 多 profile 可选。 | **P0**：前端必须暴露“设为当前/当前使用中”，并处理同名订阅区分（显示 host/更新时间/短 id）。 |
| 代理组切换 | 仅固定 `MANAGED_GROUPS=[节点选择,自动选择,故障转移]`（`profile.js:8-11`）；`getNodes/getGroups/selectNode` 仅围绕三组（`app-service.js:267-360`）；前端只展示两类 policy chip + 节点卡选“节点选择”。 | CF 含 select/url-test/load-balance 共 17 组；赔钱 profiles 选中 6 业务组。 | **P0**：通用组列表 + 每组当前值 + select 切换 + url-test/fallback 延迟刷新；load-balance 先只读展示（不伪装可编辑）。 |
| 测速 | `/api/nodes/delay` 支持单个/全部，固定 `TEST_URL=https://www.gstatic.com/generate_204`（`profile.js:12`，`app-service.js:393-451`）；并发 4 worker。 | Verge 有默认延迟测试/超时/自动延迟检测设置（`default_latency_timeout=10000`）。 | **P0**：保留全测/单测；补“测试当前组/按组测试”、超时可视、错误分类展示；P1 再做可配测试 URL。 |
| 订阅元信息 | 只返回 name/host/createdAt/active/ready/nodes/updatedAt（`profile.js:268-281`）。 | profiles.yaml extra 含 upload/download/total/expire；update_interval。 | **P1**：展示流量/到期/更新周期（若后端能拿到 provider/subscription info）；本轮至少预留 UI 槽位与数据契约。 |
| DNS/fnOS 直连 | 生成配置硬编码 fake-ip + 国内 DoH + `fnnas.com/fnnas.cn` 直连/策略（`profile.js:20-27,84-103,156-165`）；无 UI 开关/状态/验证。 | 本机 Clash 无 fnOS 域名命中。 | **P0（需求）但须诚实**：实现“fnOS 直连”开关/策略可见并默认合理；文案写“飞牛 fnOS 官方域名直连（可配置）”，不要声称来自 Clash 观测。 |
| IP 诊断/纯净度 | `src/diagnostics.js` 有 `createIpIntelligence/assessIpPurity`，但未被 http/app/web 引用（全库搜索仅定义）。 | Clash 无内置同款，但用户明确要。 | **P0**：接后端 `/api/diagnostics/ip`（经服务端代理，避免浏览器跨域/泄露），前端展示出口 IP、国家/ASN、纯净度分级与信号原因；失败降级。 |
| 国旗/地图/节点视觉 | `monogram()` 首字母 + 灰色 `.node-avatar`（`format.js:101-107`，`console.css:850-866`，`app.js:625/720/890`）；无 flags 资源、无国家解析、无地图。 | Verge 有 group icon/地区语义（样本名含国家/地区 emoji）。 | **P0**：节点/组左侧用本地 SVG 国旗（按节点名/地区码映射，未知回落地球/虚线旗，不用首字母）；P1 地图可做静态出口/节点分布卡（轻量 SVG，不引重库）。 |
| 模式 | proxy/tun 两种（`profile.js:6,113-130`；`app.js` mode cards）。 | Clash 有 rule/global/direct 等模式语义；Verge 也管理系统代理/TUN。 | **P1**：先保持 proxy/tun；全局/直连模式仅在 mihomo 配置/后端语义清楚后加。 |
| 规则编辑/协议全量 | 无规则编辑；仅渲染生成配置。 | 订阅含复杂 rules/providers。 | **P2（不做）**：不做任意规则编辑器；不声称支持所有协议编辑，仅展示/透传 mihomo 已支持信息。 |

## 4. 前端实审（成熟度 / 学生气 / 可访问性）

### 4.1 视觉与信息架构问题（按严重度）

| 严重度 | 证据（文件:行/类） | 问题 | 修改方向 |
|---|---|---|---|
| 高 | `web/assets/app.js:625,720,890` `.node-avatar` + `monogram()`；`web/assets/format.js:101-107` | 节点身份靠首字母方块（HK/NR/芯片），学生气强，无法识别国家/线路类型；与“国旗/专业视觉”要求冲突。 | 用本地 SVG flag sprite（`assets/flags/*.svg`）+ 地区码解析（JP/HK/SG/US/TW/KR/GB/DE 等）；未知用 neutral globe mark；头像尺寸 20/24/32 统一描边与半径。 |
| 高 | `web/assets/app.js:563-588` 概览实时指标卡固定 4 项；无订阅切换、无 IP/纯净度、无地图/出口位置卡 | 信息架构停留在“能看流量”，缺用户要求的关键能力入口（订阅切换/IP诊断/地图）。 | 概览增“当前订阅 + 快速切换”、“出口 IP/纯净度”卡、“出口位置（轻量地图/SVG）”卡；节点页增组切换；订阅页增激活态。 |
| 高 | `web/assets/console.css:6-40` `:root` 单暗色；`index.html:2` `data-theme="dark"` 固定；无 light token | 无亮色/系统主题；`--bg:#0c0c0c`/大量硬编码灰值可维护性差。 | 建 token：`--bg/--surface/--text/--muted/--line/--accent/--ok/--warn/--danger` + light/dark；保留暗色默认但支持 `prefers-color-scheme`/切换。 |
| 中 | `web/index.html:53-72` 登录/确认结构可用；但全站 icon 为内联 sprite，视觉语言偏“通用线框” | 品牌/产品识别弱，图标细节不够产品化（但不是首要阻塞）。 | 保留简洁线性 icon，统一 20/16px、1.5px stroke、round cap/join；品牌 mark 可微调但避免花哨。 |
| 中 | `web/assets/console.css:610,1176-1179` 页面/ toast/ shimmer 动画；`@media (prefers-reduced-motion: reduce)` 仅全局缩短到 0.01ms | 有 reduced-motion 基线（好）；但 page-in `translateY(4px)`、toast 进出、spinner/shimmer 仍属“全局粗暴关闭”，缺少“保留必要 opacity、去掉位移”。动效时长/曲线散落。 | 按 Emil 规范：只 animate transform/opacity；UI 150-220ms、drawer/modal 200-320ms；`ease-out` 入场、`ease`/`ease-in-out` 状态；reduced-motion 下保留淡入淡出、禁位移/缩放/循环。 |
| 中 | `web/assets/app.js:1093-1109` `navigate()` 渲染后直接 focus main；`renderCurrentRoute()` 整页 `innerHTML` 替换 | 整页替换会丢失局部状态/滚动感；无路由过渡分层；列表无克制 stagger。 | 页面骨架稳定，内容区局部 patch；列表首次加载可 20-40ms stagger（总时长<240ms），高频刷新不动画；切换订阅/模式用局部状态按钮。 |
| 中 | `web/assets/console.css:846-878` `.mini-route:hover` 仅背景变化；`.btn`/`.mode-choice`/`.sub-card` hover 细微但缺 pressed 反馈统一 | 交互反馈不够“工业级确定”。 | press `scale(0.98)`/背景加深 4-6%；disabled 明确对比；focus-visible 已有（好）但需检查所有自定义控件。 |
| 低 | `web/assets/console.css` 大量硬编码颜色（#181818/#222/#777…）与 magic number | 主题/品牌迭代成本高。 | 收敛到 CSS 变量与少量派生色。 |
| 低 | `web/assets/charts.js`（见 `requestAnimationFrame` 仅调度 resize，无 reduced-motion 分支） | 图表动画/刷新不感知 reduced-motion；但图表本身静态绘制风险低。 | reduced-motion 下禁用平滑过渡/闪烁；保留直接绘制。 |

### 4.2 Web Interface Guidelines 对齐（本地缓存与最新版一致）

已满足的基线：`lang=zh-CN`、`meta viewport`、`color-scheme`、`theme-color`、`aria-label/aria-live/role`、skip link、focus-visible、`prefers-reduced-motion`、`font-variant-numeric: tabular-nums`、`text-wrap`、safe-area bottom padding、触摸 `touch-action`（chart）。主要缺口：无 light theme、无 reduced-motion 细分（位移/循环）、无 URL 状态同步（筛选/页内状态）、首字母头像不可访问语义弱（应有国家/名称文本已存在但视觉误导）、缺少“复制/诊断结果”类操作的反馈规范（未来 IP 诊断会用到）。

## 5. 设计落地建议（给前端 Lead，可直接转 class/token）

### 5.1 Token（克制、工业、单 accent）

```css
:root {
  /* neutrals */
  --bg:#0b0c0e; --bg-elev:#121417; --bg-muted:#171a1f; --panel:#121417;
  --line:#23262c; --line-strong:#343943;
  --text:#f3f4f6; --text-muted:#a7adb7; --text-faint:#737a86;
  /* single accent (blue) */
  --accent:#3b82f6; --accent-ink:#dbeafe; --accent-bg:rgba(59,130,246,.12);
  /* status */
  --ok:#22a06a; --warn:#d49b2a; --danger:#e05a5a;
  /* type */
  --font-ui:"Noto Sans SC Variable","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif;
  --font-mono:"Geist Mono Variable","Geist Mono",Consolas,monospace;
  --fs-12:12px; --fs-13:13px; --fs-14:14px; --fs-20:20px; --fs-28:28px;
  --lh-tight:1.2; --lh-body:1.5;
  /* layout */
  --r-4:4px; --r-6:6px; --r-8:8px; /* 优先 4/6，卡片最多 8 */
  --s-4:4px; --s-8:8px; --s-12:12px; --s-16:16px; --s-24:24px; --s-32:32px;
  --shadow:0 1px 2px rgba(0,0,0,.24); /* 克制，不做大霓虹阴影 */
  /* motion */
  --ease-out:cubic-bezier(0.2,0.8,0.2,1);
  --ease:cubic-bezier(0.2,0,0,1);
  --dur-120:120ms; --dur-160:160ms; --dur-200:200ms;
}
```
亮色模式仅反转 neutral，accent/status 保持同语义；边框用 hairline（1px，低对比 #d9dde3/#23262c）。禁用彩色渐变大背景、玻璃拟态堆叠。

### 5.2 组件规则（映射现有 class）

- `.btn`：默认 `background:var(--bg-muted); border:1px solid var(--line); color:var(--text)`；hover 边框/底色 +4% 亮度；active `transform:scale(0.98)`（160ms ease-out）；disabled `opacity:.45; cursor:not-allowed`；primary 仅用于一个主动作（添加订阅/保存）`bg:var(--accent)`。 
- `.node-card/.sub-card/.metric-card`：`border:1px solid var(--line); radius:6px; shadow:none`; hover 仅边框变 `--line-strong`；selected 用左侧 2px accent 条或细边框+淡 accent 背景，不用大面积发光。
- `.node-avatar`（替换）：24x24/32x32 SVG flag 容器，`radius:4px`，`border:1px solid var(--line)`；图片 `object-fit:cover`；fallback `<svg globe>`。不要字母底色哈希。
- `.delay-badge`：数字用 `tabular-nums`；色彩仅文字/小圆点表达（绿<180ms/黄<400ms/红>=400ms/灰无响应），背景保持中性。
- `.skeleton`：保留 shimmer，但 reduced-motion 下静态灰块；避免布局跳动（固定高度）。
- Toast：右下/顶部一致；enter opacity+translateY(4px) 160ms，exit 120ms；`aria-live="polite"` 已有。

### 5.3 动效（Emil / web-interface-guidelines 约束）

- 只动画 `transform/opacity`；禁止 `transition: all`（当前 CSS 有少量具体属性，继续保持）。
- 时长：hover/press 120-160ms；面板展开/筛选 160-200ms；页面内容淡入 160-200ms、位移 <=4px；列表 stagger 20-40ms/项、总长 <=240ms，且仅首次渲染/显式筛选触发，高频轮询更新不触发。
- 键盘/高频操作（测速、切换节点、刷新）不给慢动画；按钮 busy 用 spinner 即可。
- `prefers-reduced-motion: reduce`：禁位移/scale/loop/shimmer 动画，保留 120ms opacity（不要 0.01ms 全杀，避免状态不可感知）；charts 不做补间。
- `transform-origin`：popover/菜单从触发器方向（若后续加菜单）；modal 保持中心。

### 5.4 国旗与地图（专业、轻量、可离线）

- 国旗：本地 SVG 静态资源 `web/assets/flags/{jp,hk,sg,us,tw,kr,gb,de,...}.svg`（MIT/公有来源需在 README/许可证注明）；Windows emoji 国旗不可靠，**禁止依赖 emoji**。
- 解析：从节点名提取地区码/中文地区词（`🇯🇵/日本/JP/Tokyo/HKG/HK/香港/...`）映射；失败显示 `globe` 图标。映射表放 `format.js`/新 `flags.js`，纯函数可测。
- 地图：P1 用轻量世界 SVG 底图 + 若干城市/国家锚点圆点（仅当前出口/节点分布聚合），不引入 WebGL/three/重地图 SDK；颜色走 token；离线可用。

### 5.5 信息架构（实用优先）

建议六入口但合并为五页减少堆叠：`概览 / 节点 / 订阅 / 诊断(IP) / 设置`（地图并入概览“出口位置”卡，不单独空页）。若必须六导航，可把“诊断”与“地图”合并为“网络诊断”页。每页一个主任务：概览=看状态+快速切换；节点=选组/选节点/测速；订阅=管理+激活；诊断=一键 IP/纯净度/DNS/fnOS 直连检查；设置=模式/密码/核心信息。

## 6. P0 落地清单（本轮必须）

- 订阅：前端接 `/api/subscriptions/:id/activate`；卡片显示“当前使用中”状态与切换按钮；同名订阅显示 host/更新时间区分。
- 组切换：后端扩展为通用 proxy groups（至少 Selector/URLTest/Fallback 全量，不限三名字）；前端按组渲染当前 now + 可选项；支持 select 切换；URLTest/Fallback 提供测速/刷新动作。
- 测速：保留全测/单测；显示失败原因分类（已有 `#delayErrorMessage`）；组级测速入口。
- DNS/fnOS 直连：暴露配置状态与检测结果；文案准确（官方域名直连）；无 Clash 证据时不伪称“Clash 同款”。
- IP 诊断：接通 `diagnostics.js` 到 HTTP API + 前端“一键检测”卡（出口 IP/国家/ASN/纯净度分级/原因）；服务端请求外部情报，超时降级。
- 国旗/视觉：替换 `monogram` 头像为 SVG 国旗/中性图标；统一 icon 尺寸 stroke。
- UI：token 化、pressed/focus/disabled/error/success 状态完整、reduced-motion 细化、去学生气首字母。
- 验证：`npm run check && npm test`；补订阅激活/组切换/诊断 API 测试；真实浏览器桌面+390px 截图。

## 7. 上架 fnOS 商店 / 材料缺口

| 项 | 当前证据 | 缺口 |
|---|---|---|
| 许可证 | `README.md` 含 MIT；LICENSE 文件未在根目录看到（需确认） | 补 `LICENSE` 文件（MIT 全文）与第三方字体/图标/flag 许可证清单。 |
| 截图/成品 README | 有 `docs/screenshots/desktop-overview.png`、`mobile-overview.png`，README 有概览图 | 升级后需刷新截图（概览/节点/订阅/诊断/设置，桌面+移动）；README 补新能力与隐私说明。 |
| 隐私/安全 | README 提到订阅本地保存、密码 scrypt；CSP/HttpOnly/SameSite 已有（`http.js:28-35`） | 需写明：IP 诊断会向第三方 IP 情报源发起服务端请求（哪些域名/可关闭）；不上传订阅 URL/节点凭据。 |
| 版本/变更 | `package.json` version 2.0.0，无 changelog | 需要 semver bump + CHANGELOG/release notes。 |
| 多架构/兼容 | README 称 amd64-compatible，Dockerfile/compose 面向 x86 | fnOS 商店通常需声明架构（x86_64/arm64）；未验证 arm64 构建/运行。 |
| 包规范 | 有 Docker 构建/compose，无 fnOS 应用包清单（manifest/icon/签名/权限声明） | 需按 fnOS 开发者/商店规范补包元数据、权限说明（NET_ADMIN/TUN/host network）、卸载/升级/数据迁移说明。 |
| 测试 | `npm run check && npm test`（37 项） | 新增功能需补测试；真实 fnOS/TUN/代理回归按 verification.md 模板复测。 |

## 8. 风险与诚实边界

- 不声称“完全复制 Clash Verge”：Clash Verge 含 TUN 服务模式、脚本/merge/ruleset/provider 编辑器、系统代理守卫、tray、热键、更新器等；EasyNet 本轮聚焦控制台可用能力（P0）。
- 不伪造未验证能力：load-balance/复杂 rule-provider/proxy-provider 本轮先只读/透传展示，不提供编辑。
- fnOS DNS 直连：当前代码已有硬编码（fnnas.com/fnnas.cn），本机 Clash 未见 fnOS 命中；上线前需以 fnOS 官方域名文档/实测确认。
- 订阅切换后端已具备但前端未接线（`http.js:256-261`）——这是低风险高收益修复点，但需验证多订阅下 selector/provider 行为。
