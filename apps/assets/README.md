# 3.app/assets 目录约定

> 一个 app 一个与 HTML 同名的资源目录；第三方库与跨 app 共享模块单独存放。

## 顶层

| 目录 | 内容 |
|---|---|
| `symbols.json` | 标的表与 ETF 面板清单的唯一事实源（quant 的 `items` + b-etf 的 `etf_panels`，前后端共用） |
| `a-quant/` | `a-quant.html` 专用：`terminal.css` / `terminal.js` / `engine.js` / `lightweight-charts.standalone.production.js` |
| `b-etf/` | `b-etf.html` 专用：`b-etf.css` / `chart.umd.min.js` |
| `f-tiktok/` | `f-tiktok.html` 专用：`f-tiktok.css` |
| `g-car/` | `g-car.html` 专用：`car.css` / `car.js` / `models/` / `draco/`（Three.js 模型与解码器） |
| `h-fighter/` | `h-fighter.html` 专用：`fighter.css` / `fighter.js` + React / ReactDOM 运行时 |
| `i-md/` | `i-md.html` 专用：`i-md.css` + `marked.min.js` / `highlight.min.js` / `katex.min.*` |
| `j-mermaid/` | `j-mermaid.html` 专用：`j-mermaid.css` |
| `lib/` | 跨 app 第三方库：`mermaid.min.js`（i-md + j-mermaid 共用） |
| `shared/` | 自研跨 app 模块：`num.js` / `share.js` / `theme.js` |

## 规则

1. 新增 app 时，建同名资源目录：`x-foo.html` ↔ `assets/x-foo/`。
2. **只被一个 app 用的东西放它自己的目录**；确实跨 app 复用的才放 `lib/`（第三方）或 `shared/`（自研）。
3. `g-car/` 内部文件路径由 `car.js` 里的 `./assets/g-car/...` 前缀解析；改目录名时先改这两处再改 HTML。
4. 构建时 `1.site/src/site/assets.js` 会整体复制本目录到 `dist/apps/assets/`，所以这里的子目录结构会原样出现在产物里。
