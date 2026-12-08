<div align="center">
  <img src="src-tauri/icons/128x128.png" alt="BudingCat 应用图标" width="96">
  <h1>BudingCat</h1>
  <p><strong>一只陪你敲键盘的小猫。</strong><br>A little cat to keep you company at your desk.</p>
  <p>
    <a href="https://github.com/Yooukun/BudingCat/releases/tag/v0.2.0"><img alt="v0.2.0 Release" src="https://img.shields.io/badge/Release-v0.2.0-c87039"></a>
    <img alt="macOS Apple Silicon" src="https://img.shields.io/badge/macOS-Apple%20Silicon-54504b">
    <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-54504b">
    <a href="LICENSE"><img alt="License GPLv3" src="https://img.shields.io/badge/License-GPLv3-63815e"></a>
  </p>
  <p><strong>简体中文</strong> | <a href="README_EN.md">English</a></p>
  <img src="docs/images/budingcat-hero.gif" alt="布丁、蛋卷和蛋仔一起敲键盘，按键气泡弹出，猫尾拍键后收回" width="920">
</div>

## 为什么做 BudingCat

最近刷到很多可爱的桌宠产品，被种草后也下载了不少自己用。各家的原创和定制小猫都很萌，但养猫的人大概都懂——**最可爱的，永远还是自己家的猫**。

只是以前想把自家猫请上桌面，要么门槛太高做不到，要么效果总差那么点意思。好在这个时代有 AI，再加上 **KuroCat**、**Mechvibes** 等优秀开源项目作者打下的基础（真心感谢各位开源大大！），折腾了许久，终于把我家的猫咪请上了桌面。

现在也把这个项目开源出来，并内置了**皮肤 DIY 工坊**：

- **新手 / 铲屎官**：只要上传一张自家猫咪端坐的正面照（不限画风），在工坊里跟着步骤微调，就能比较自然地让它陪你敲键盘（已经尽力打磨，后续也会继续优化效果）；
- **画师 / 动手党**：也支持自己绘制并上传「躯干、左右前臂、尾巴」的分层 PNG，动作衔接会更加丝滑自然。

感谢你的喜欢和支持，祝你和自家小猫码字愉快！

## 核心特色

### 三只原创手绘猫咪，陪你打字，也会换班

布丁、蛋卷和蛋仔会跟着你的键鼠、触控板、数位板和手柄一起动。摸头会呼噜，戳鼻会斗鸡眼，戳尾巴会回头看你。每打满 500 字就能攒一根猫条，换猫时还能看两只猫亲自交班。键鼠音效和呼噜声可以分别开关。

### 绘本手绘、极简原生，还有会弹出来的按键气泡

小屋和工坊都有**绘本手绘**与**极简原生**两套界面，日间和夜间可随系统切换。敲键时，猫咪身旁会实时弹出相应的**按键气泡**，修饰键和字母键清晰可读，演示快捷键或录屏时也一目了然。AI **状态提示气泡**可以跟随界面风格，也可以独立设置。

![绘本手绘与极简原生的小屋外观页和按键气泡实拍](docs/images/ui-styles.webp)

![BudingCat 小屋与猫咪装扮](docs/images/budingcat-house.webp)

### 皮肤 DIY 工坊，把自家小猫请上桌

跟着四步指引导入去底、拆件修补、实时试演，最后体检导出。尾骨默认用 3 个点粗调，开启「精细尾骨」后可用 5 个点细修。单层 PNG 可以单独导出和替换，方便在熟悉的绘图软件里慢慢打磨。满意后一键上桌，也可以导出 `.budingcat` 分享。

![皮肤 DIY 工坊的尾尖、尾中、尾根三点、精细尾骨开关和实时试演](docs/images/diy-workshop.webp)

### AI 编程搭子、密码防偷窥与 OBS 透明源

在「AI & 直播」里一键复制 MCP 配置或同步任务 Hook。Claude Code、Codex、Antigravity 等会话的工作、思考、等待、完成和出错状态会用彩色**提示气泡**与猫咪表情实时播报，多会话气泡会向上叠放，给猫脸留出空间。系统识别到密码输入时，猫咪会自动闭眼。直播时可将内置透明背景页直接添加到 OBS。

![Codex 的六种彩色状态气泡，展示日间与夜间效果](docs/images/agent-status.webp)

### 原生轻量，日常陪伴离线可用

基于 Rust 和 Tauri v2，使用系统 WebView，安装包无需附带浏览器内核。桌宠、互动和工坊在本机运行，离线也能使用。BudingCat 没有遥测，按键内容、导入图片和皮肤都在本机处理。

## 下载与安装

**请仅通过本仓库的 [GitHub Releases](https://github.com/Yooukun/BudingCat/releases) 下载安装包，避免使用来源不明的第三方下载。** 发布页提供安装包的 SHA-256 校验值。

### macOS（Apple 芯片）

解压 `BudingCat-0.2.0-macOS-arm64.zip`，把 BudingCat 拖到「应用程序」并打开。首次使用需要两项权限。

1. 打开「系统设置 → 隐私与安全性 → 辅助功能」，允许 BudingCat。
2. 回到「隐私与安全性 → 输入监控」，允许 BudingCat，然后退出并重新打开应用。

可以在小屋的「系统设置」查看输入监控状态。

### Windows（x64）

运行 `BudingCat_0.2.0_x64-setup.exe`，按安装向导完成安装。如果以管理员权限运行的游戏里猫咪收不到键鼠输入，可以从小屋的「系统设置」选择「以管理员身份重启」。

<details>
<summary>安装与权限常见问题（FAQ）</summary>

**macOS 提示「无法验证开发者」或「已损坏」**

Mac 包使用项目的独立签名，尚未经过 Apple 公证。请先从正式发布页重新下载并核对 ZIP 的 SHA-256。确认文件一致后，可尝试右键选择「打开」，或在「系统设置 → 隐私与安全性」里选择「仍要打开」。若校验确认无误、提示仍由隔离属性引起，可对这个应用单独执行以下命令，再重新打开。[Apple 关于安全打开应用的说明](https://support.apple.com/zh-cn/102445)

```sh
xattr -cr /Applications/BudingCat.app
```

**macOS 覆盖升级后猫咪不响应按键**

前往「系统设置 → 隐私与安全性 → 输入监控 / 辅助功能」，移除旧的 BudingCat 条目，重新添加并允许「应用程序」里的 BudingCat，然后重启应用。

**Windows 出现蓝色 SmartScreen 提示**

核对安装包来源和校验值后，点击「更多信息 → 仍要运行」。

**Windows 管理员权限游戏里不响应键鼠**

从小屋的「系统设置」选择「以管理员身份重启」。

</details>

## 互动与快捷键

| 操作 | 猫咪会做什么 |
| --- | --- |
| 在头顶来回移动鼠标 | 眯起眼睛，发出呼噜声 |
| 点一下鼻尖 | 斗鸡眼，然后打个小喷嚏 |
| 点一下尾巴 | 缩尾巴，转头看你 |
| 按住猫身拖动 | 拎起后颈，也能移动桌宠的位置 |
| 启用鼠标穿透后，按住 `Alt`（Mac 为 `⌥`） | 临时恢复与猫咪的互动 |
| `⌥⇧1`–`⌥⇧6` 或 `Alt+Shift+1`–`Alt+Shift+6` | 按顺序触发开心、生气、戳鼻、爱心、晃晕和瞌睡 |
| 在小屋的「猫窝互动」选择「喂一根」 | 把猫条移到嘴边，长按挤出肉泥。右键或 `Esc` 退出 |

## 从源码构建

准备 Node.js、Rust stable 和对应平台的 [Tauri 构建环境](https://v2.tauri.app/start/prerequisites/)。

```sh
npm ci
npm run tauri:dev
npm run tauri:build
```

## 请小猫吃根猫条

BudingCat 完全免费且核心代码开源。如果布丁、蛋卷、蛋仔或你自己请上桌的小猫陪你度过了不错的码字时光，欢迎请它们吃根猫条。每一份心意都是持续打磨动画、外设和 DIY 工坊的动力——不赞赏也完全不影响任何功能，点个 ⭐ Star 同样很开心！

<div align="center"><img src="docs/images/sponsor-wechat.webp" alt="微信赞赏码" width="200"></div>

## 开源协议与版权

Copyright (c) 2026 XANDER NG

BudingCat 的程序代码采用 [GNU 通用公共许可证第 3 版（GPLv3）](LICENSE)。感谢 **KuroCat** 及其贡献者为这只小猫打下基础。KuroCat 上游代码和 Mechvibes 的 18 个键盘音频保留原始 MIT 许可。第三方来源和完整条款见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

BudingCat 的品牌、应用图标与 Logo、布丁／蛋卷／蛋仔的官方原创美术，以及原创录音 `tail_poke_yowl.mp3` 由 XANDER NG 保留全部版权。这些素材仅限随 BudingCat 官方软件分发及个人非商业使用。单独商用、二次分发或用于其他软件和衍生作品，须取得书面授权。

欢迎提交 [Issue](https://github.com/Yooukun/BudingCat/issues) 和 [PR](https://github.com/Yooukun/BudingCat/pulls)，也欢迎用 DIY 工坊和 [开放皮肤格式](docs/budingcat-v2.md) 制作并分享你有权使用的 `.budingcat` 皮肤。
