# 开发提示词：像素迷你音乐播放器

你是一名 Electron 桌面工程师。请从零实现一个仅自己使用的 Windows 桌面应用：像素风格的网易云音乐迷你播放器。应用不做服务端，所有数据、登录态和播放控制都在本机完成。

把本文当作完整需求与实现约束。按「验收清单」逐项自测，不要只做界面截图。

---

## 1. 硬性约束

- Electron 38 + Node 24，渲染层用原生 HTML/CSS/JS，不引入 React/Vue 等框架。
- 优先 Windows；必须适配多显示器混合 DPI（例如主屏 200%、副屏 150%）。
- 界面语言为简体中文。
- 网易云部分使用 `NeteaseCloudMusicApi` 的官方客户端会话；不要逆向付费/DRM，不绕过版权限制。
- 不把任何账号 cookie、私钥、token 写进代码或分发包。
- 除非用户明确要求「打包/免安装/出 zip」，否则只更新本地开发版本，不重建 `dist/`。

---

## 2. 技术栈与目录

依赖：

```json
{
  "dependencies": { "NeteaseCloudMusicApi": "^4.34.1" },
  "devDependencies": { "electron": "^38.0.0" }
}
```

字体：Fusion Pixel Font（OFL），使用 10px 与 12px 简体中文子集：

```text
assets/fonts/fusion-pixel-10px-proportional-zh_hans.ttf.woff2
assets/fonts/fusion-pixel-12px-proportional-zh_hans.otf.woff2
```

目录：

```text
main.js                主进程：窗口、托盘、代理、接口分发
preload.js             渲染层 API 桥
src/api.js             可选：ncm-cli 开放平台凭证、RSA 签名
src/official.js        网易云官方会话：扫码、cookie、搜索、取流、歌单、每日、漫游、红心
src/service.js         根据是否登录官方账号分发到 official / open
src/index.html
src/style.css
src/renderer.js
assets/fonts/          字体与许可证
assets/tray16.png      托盘图标 16px
assets/tray32.png      托盘图标 32px
assets/app.ico         exe/快捷方式图标
```

---

## 3. 窗口与系统集成

### 3.1 尺寸

- 迷你态内容尺寸：`320 × 176`
- 展开态内容尺寸：`380 × 590`
- 最小内容尺寸：`300 × 174`
- 无边框窗口，自绘 26px 标题栏；标题栏可拖拽，按钮区不可拖拽。
- 使用 `useContentSize: true`，创建后再调用 `setContentSize` 明确内容尺寸。不要只依赖 `width/height`，混合 DPI 下 Electron 会按主屏比例缩放，导致内容被裁。

### 3.2 尺寸与模式记忆

- `window.json` 保存 `{x, y, width, height, expanded}`。
- 启动时恢复位置和尺寸；旧记录没有 `expanded` 时，用高度推断：`height > 240` 视为展开。
- 展开/收起时立即写 `expanded`，并保存尺寸。

### 3.3 关闭、托盘、单实例

- 标题栏 `×` 直接退出，不缩托盘。
- 托盘菜单：显示/隐藏、播放/暂停、上一首、下一首、退出；托盘图标用像素黑胶，16px + 32px 两档表示。
- 单实例锁：重复启动时聚焦已有窗口，不开第二份、不出现两路声音。测试/截图模式跳过锁。
- 媒体键：`MediaPlayPause`、`MediaNextTrack`、`MediaPreviousTrack`；注册失败时依次回退到
  `Ctrl+Shift+Space`、`Ctrl+Shift+←/→`。
- 渲染层同时注册 `navigator.mediaSession` 的 play/pause/prev/next/seek 处理器。

---

## 4. 网易云音乐链路

### 4.1 授权

主线：官方客户端会话（独立 cookie 文件）。

1. `login_qr_key` 获取 unikey。
2. `login_qr_create` 本地生成二维码图片。
3. 轮询 `login_qr_check`，`code === 803` 即登录成功，保存 cookie。
4. cookie 清洗：只保留 `k=v`，去掉 `Max-Age/Expires/Path/Domain/HttpOnly/Secure/SameSite`。不清洗会导致写接口 401。
5. 每个请求带 `realIP`（从 `api.ipify.org` / `api.ip.sb` / `ifconfig.me` 取一次并缓存），作为 `X-Real-IP` 规避风控。

可选回退：读取本机 `~/.config/ncm-cli` 的开放平台凭证。

- deviceId 来自 `~/.netease_mcp_device.json`。
- AES-256-CBC 解密 `credentials.enc.json` / `tokens.enc.json`，密钥为 `sha256(deviceId)[0:32]`。
- 请求 `https://openncm.music.163.com`，参数含 `appId`、`signType=RSA_SHA256`、`timestamp`、设备 JSON、`bizContent`、`accessToken`。
- `sign` 为参数按 key 排序拼接 `k=v&...` 后 RSA-SHA256 Base64。
- 开放平台曲库小于官方客户端，`playFlag=false` 的录音无取流地址，和账号 VIP 无关。

### 4.2 取流

- 官方会话使用旧版 `song_url`，按 `1999000 → 999000 → 320000 → 128000` 逐级回退。
- 不要使用 `song_url_v1`：容易返回 `-460 网络环境存在风险`。
- 界面显示实际档位；有 hires 显示 hires，否则 lossless/标准。

### 4.3 接口

| 能力 | 接口/模块 |
|---|---|
| 搜索 | `search` |
| 取流 | `song_url` |
| 登录信息 | `login_status` |
| 歌单 | `user_playlist`、`playlist_track_all` |
| 创建歌单 | `playlist_create` |
| 加歌到歌单 | `playlist_tracks`，`op=add`，`pid`、`tracks` |
| 删歌单 | `playlist_delete` |
| 每日推荐 | `recommend_songs`，取 `data.dailySongs` |
| 漫游/私人 FM | `personal_fm`，`mode=EXPLORE`，每次 3 首 |
| 红心状态 | `song_like_check` |
| 红心开关 | `like`，`like` 必须是字符串 `'true'/'false'` |
| 歌词 | `lyric` |

注意：`playlist_track_add` 在当前账号会返回 401「无权限操作歌单」，用 `playlist_tracks` 的 `op=add`。

### 4.4 本地音频/图片代理

浏览器直接播放音乐 CDN 会因跨域拿不到 Web Audio 数据，且封面无法取像素做 canvas 分析。主进程起一个只听 `127.0.0.1` 的 HTTP 代理：

- `/audio?u=<url>`、`/img?u=<url>`
- 只允许 `*.music.126.net`
- 返回 `Access-Control-Allow-Origin: *`
- 转发 `Range`，支持 `206`
- 跟随最多 4 次 3xx，保留 Range
- 上游使用 keep-alive Agent；30 秒无数据超时
- 错误写诊断日志，不记录完整签名 URL

渲染层 `<audio>` 必须设置 `crossOrigin="anonymous"` 再用代理地址，否则频谱全 0 或被静音。

### 4.5 播放器

- 单曲播放、暂停、上一首/下一首、进度拖动（暂停时点击也要立即定位并更新 UI）。
- 音量：自绘分段滑块，不用原生 range。
- 循环模式：顺序 / 单曲 / 随机；随机模式“上一首”回到上一首随机曲目；模式写入 localStorage。
- 队列：点击切歌；无版权/不可播条目置灰并标 `N/A`，点击提示，自动切歌跳过。
- 断点续播：保存队列（精简字段）、当前索引、位置、模式、是否漫游；启动恢复曲目和位置，但**保持暂停，不自动播放**。
- 播放看门狗：
  - 非加载状态 5 秒不前进就恢复；`networkState=LOADING` 且 `readyState<3` 时给 15 秒缓冲。
  - 两次恢复间隔至少 15 秒。
  - 恢复时重新取流、跳到原位置继续，状态栏提示「音频已重新连接」。
- `backgroundThrottling: false`，避免最小化/隐藏时 `timeupdate` 被节流误判卡顿。
- 诊断日志：`userData/diag.log`，记录 audio waiting/stalled/error、watchdog 的 ready/net/hidden、代理状态码与 Range。

### 4.6 音乐功能

- 搜索歌曲，点击播放。
- 歌单：创建/收藏列表；打开歌单只浏览，不打断当前播放；`播放全部` 替换队列，`加入队列` 追加。
- 新建歌单、把当前歌曲加入自建歌单。
- 每日推荐：载入 `dailySongs`（通常 30+ 首）并播放第一首可播歌曲。
- 漫游：载入私人 FM 歌曲并自动续歌；队列剩余 ≤ 4 首时再取一批，按 id 去重追加。
- 红心：查状态并切换，失败提示需要官方登录。
- 歌词：解析 LRC，在展开态和底部状态栏显示当前行。

---

## 5. 界面与视觉

### 5.1 字体与图标

- 正文 10px、歌名 12px，使用 Fusion Pixel 10/12；不要用系统无衬线替代像素字体。
- 所有图标用内联 SVG：整数网格、`shape-rendering="crispEdges"`、`fill: currentColor`。
- 上一首/下一首/播放用显式阶梯路径，斜边要有 1px 台阶，不要平滑斜线。
- 控制条按钮统一高度 26px；红心、上一首、播放、下一首、模式按钮必须同高。
- 音量条左侧加像素喇叭图标，右侧分段滑块。

### 5.2 皮肤

20 套内置皮肤，全部用 CSS 变量实现：

`neon / gameboy / amber / vapor / ice / arcade / mono / sakura / ocean / coffee / forest / sunset / cyber / blood / mint / lavender / desert / midnight / cherry / matrix`

另加 DIY：

- 用户可选背景、面板、边框、文字、强调、提示 6 个颜色。
- 派生色：`panel-2`、`line-hi`、`muted`、`accent-dim` 由所选颜色混合得到。
- 选择写入 localStorage，重启保持。
- 皮肤菜单用双列格子；标题栏 `◑` 打开，`T` 循环切换。

### 5.3 布局

- 标题栏：`ID`、换肤、置顶、展开、最小化、关闭。
- 紧凑态：封面、歌名、歌手、进度、时间、档位、上一首/播放/下一首/红心/顺序/音量。
- 展开态：歌词行、`SEARCH / PLAYLISTS / DISCOVER` 三个标签、搜索/歌单/发现面板、队列。
- 歌单与队列标题栏右侧有 `▾/▸` 折叠按钮，collapsed 状态写入 localStorage；折叠后另一块占满剩余空间。
- 面板和队列使用 `flex: 1 1 0`，`min-height: 0`，外层 `overflow: hidden`。不要让队列的巨大内容把搜索面板压成 0 高，否则会出现文字互相覆盖。
- 迷你态底部固定状态栏：
  - 有通知显示通知，无通知显示当前歌词，无歌词显示「♪ 歌名 — 歌手」。
  - 边框/底色取封面主色，低透明度，不使用红色告警框。
  - 文本超宽时做无缝横向滚动：复制一份文本，间隔 24px，按文本宽度计算时长。
- 展开态状态栏默认隐藏，只有出现通知时临时显示。

### 5.4 封面与频谱

- 封面 canvas 内部 128×128，CSS 显示 60×60，像素点比 48×48 更细。
- 频谱是真实 Web Audio 数据：
  - `AnalyserNode`，`fftSize=512`，32 条柱，对数分频。
  - 叠在封面图底部，无独立背景；`screen` 混合，柱顶 1px 暗线，高度和透明度随幅度变化。
  - 颜色取封面主色，提饱和/提亮后使用。
  - 30fps 绘制；暂停或窗口隐藏时停帧；恢复播放再启动。
  - 不要用 CSS 假动画代替。

---

## 6. 关键坑与已验证解法

| 现象 | 原因 | 解法 |
|---|---|---|
| 启动窗口内容被裁 | 混合 DPI 下 `width/height` 被按主屏比例缩放 | `useContentSize + setContentSize`，恢复时再设一次 |
| 队列一大，搜索/歌单内容压到队列上 | 队列 `flex-basis:auto` 用内容高度撑开 | 面板与队列 `flex:1 1 0`、`min-height:0`、外层 overflow hidden |
| 暂停后点进度条没反应 | `seeking` 屏蔽了 timeupdate，松手没重绘 | 点击/拖动立即改 `currentTime` 并刷新进度，暂停也生效 |
| 打开歌单 B 打断歌单 A | 打开歌单直接改 queue/current/audio | 打开只浏览；`播放全部` / `加入队列` 才改播放 |
| 界面显示在播但进度卡住 | 流中断未触发 pause/ended | 5/15 秒自适应看门狗，重新取流并原位续播 |
| 看门狗反复重连 | 缓冲超过 5 秒就重取，重置缓冲 | 加载中给 15 秒；非加载 5 秒；恢复间隔 15 秒 |
| 最小化后频繁误判卡顿 | Chromium 后台节流 timeupdate | `backgroundThrottling:false`，可见时恢复 AudioContext |
| 红心取消无效 | 库比较字符串 `'false'`，传布尔 false 被当成 true | 传字符串 `'true'/'false'` |
| 加歌到歌单 401 | `playlist_track_add` 在账号下无权限 | 用 `playlist_tracks`，`op=add` |
| 写接口 401 | 扫码 cookie 带 Max-Age/Expires/Path 属性，污染 `__csrf` | 保存和加载前清洗成纯 `k=v` |
| 大窗口里只有迷你界面 | 只记尺寸没记模式 | 持久化 `expanded`，旧记录按高度推断 |
| 窗口可缩到组件重叠 | 最小宽度过小 | 最小内容宽 300；控制条按钮统一高度 |
| 频谱没有数据 | 跨域音频接 Web Audio 被污染 | 本地代理 + `crossOrigin=anonymous` |
| 封面主色取不到 | 跨域图片污染 canvas | 图片也走本地代理并加 CORS |

---

## 7. 验收清单

### 7.1 自动化/自测命令建议

在 `main.js` 中实现这些参数，每个模式自测后 `app.quit()`：

```text
--selftest        搜索 + 取流，打印歌曲与 br/level/type
--playtest        实际解码播放 4 秒，volume=0
--smoke           走完整 IPC：搜索、歌词、歌单、每日、漫游、取流
--uitest          播放、暂停后 seek、频谱数据、音量、折叠按钮、看门狗恢复
--discovertest    每日推荐入队播放；漫游 12 首，扩容到 24 首
--pltest          新建临时歌单 → 加入当前歌曲 → 删除，验证 toast
--layoutdebug     打印窗口 bounds/内容尺寸、各区块高度
```

关键预期：

- 每日推荐返回 30+ 首；漫游每批 3 首。
- 无损歌曲返回 `level=lossless/hires`。
- 暂停后点进度条 50%，`currentTime` 与进度条同步。
- 打开歌单不改变当前队列与正在播放曲目。
- 迷你/展开切换后窗口尺寸正确。

### 7.2 手动验收

1. 启动为上次的迷你/展开模式，位置、大小正确；重复启动不出现第二实例。
2. 扫码登录网易云；搜索、播放无损、红心、歌词、切歌、暂停、进度拖动正常。
3. 歌单浏览不打断播放；播放全部/加入队列/新建歌单/加入当前歌曲正常。
4. 每日推荐和漫游可用；漫游到队尾自动续歌。
5. 关闭应用再开，恢复队列、曲目、位置，但保持暂停。
6. 20 套皮肤 + DIY 生效并记住；状态栏通知/歌词切换、超长滚动、颜色随封面。
7. 托盘显示/隐藏、播放控制、退出正常；关闭按钮直接退出；媒体键或备用快捷键可用。

---

## 8. 安全与分发

- 所有凭证只存本机：网易云 cookie、窗口尺寸文件。
- 不要把 cookie、私钥、token 打进代码或免安装包；分发包默认不带登录态，首次运行扫码。
- 如确需打包，使用 electron-packager，`--no-asar`，资源目录要能被 `nativeImage` 和字体文件直接读取；便携版把 `userData` 指到 exe 同级 `data/`，并提示用户 `data/` 内含凭据、不要外发。
- 打包不是默认动作。只有用户明确说「打包」「免安装」「出 zip」时才执行。

---

## 9. 交付顺序建议

1. 主窗口 + 像素 UI + 搜索/播放 + 本地代理。
2. 网易云扫码登录、取流、歌单、红心、歌词、每日、漫游。
3. 队列/播放模式/断点续播/看门狗/频谱。
4. 20 套皮肤 + DIY + 状态栏 + 折叠。
5. 按验收清单跑自动化与手动测试，修正布局和登录持久化。