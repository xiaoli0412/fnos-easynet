# 第三方组件与素材

EasyNet 的 **Node.js 运行时没有第三方 npm 依赖**。下表列出的项目只用于在开发阶段生成随仓库分发的静态 SVG、字体、图标与地图路径；最终镜像与运行时不包含这些构建工具，也不在运行时访问它们的 CDN。

| 组件 | 版本 | 在成品中的用途 | 许可证与归属 |
| --- | --- | --- | --- |
| [Phosphor Icons Core](https://github.com/phosphor-icons/core) | 2.1.1 | 控制台内联 SVG 图标（自其 Duotone 图标集选取） | MIT，见 [许可证副本](licenses/phosphor-icons-MIT.txt) |
| [flag-icons](https://github.com/lipis/flag-icons) | 7.5.0 | `web/assets/flags/` 下的本地 4:3 国/地区旗帜 | MIT，见 `web/assets/flags/LICENSE.flag-icons.txt` |
| [World Atlas](https://github.com/topojson/world-atlas) | 2.0.2 | 世界地图 1:110m 国家边界，源自 Natural Earth | ISC，见 [许可证副本](licenses/world-atlas-ISC.txt) |
| [TopoJSON Client](https://github.com/topojson/topojson-client) | 3.1.0 | 将世界地图拓扑展开为经纬度几何 | BSD-3-Clause，见 [许可证副本](licenses/topojson-client-BSD-3-Clause.txt) |
| [d3-geo](https://github.com/d3/d3-geo) | 3.1.1 | 生成世界地图的投影 SVG 路径与标记位置 | ISC，见 [许可证副本](licenses/d3-geo-ISC.txt) |
| [Apache ECharts](https://echarts.apache.org/) | 4.9.0 | 仅使用其 `map/json/china.json` 省级边界生成离线地图；不是运行时依赖 | Apache-2.0，见 [许可证副本](licenses/echarts-Apache-2.0.txt) 与 [NOTICE](licenses/echarts-NOTICE.txt) |
| [Geist、Geist Mono 与 Noto Sans SC](https://fontsource.org/) | 见 `web/fonts/` | 随应用分发的本地界面字体 | SIL Open Font License 1.1；各目录保留原始 `OFL.txt` |

地图、旗帜与图标的生成脚本仅属于本地开发工具，不随运行时交付。节点所在国家或城市是根据节点名与本机规则推断的展示近似，不代表服务商实测地理位置；详情见项目 README 的“能力边界”。
