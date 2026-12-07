<div align="center">
  <img src="src-tauri/icons/128x128.png" alt="BudingCat 应用图标" width="96">
  <h1>BudingCat</h1>
  <p><strong>一只陪你敲键盘的小猫。</strong><br>A little cat to keep you company at your desk.</p>
  <p>
    <a href="https://github.com/Yooukun/BudingCat/releases/tag/v0.2.0"><img alt="v0.2.0" src="https://img.shields.io/badge/版本-0.2.0-c87039"></a>
    <img alt="macOS Apple 芯片" src="https://img.shields.io/badge/macOS-Apple%20Silicon-54504b">
    <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-54504b">
    <a href="LICENSE"><img alt="License GPLv3" src="https://img.shields.io/badge/License-GPLv3-63815e"></a>
  </p>
</div>

![BudingCat 小屋与猫咪装扮](docs/images/budingcat-house.webp)

## 和猫咪一起上桌

- **布丁、蛋卷和蛋仔**会跟着你的键鼠动作。来回摸摸头会听见呼噜，轻戳鼻尖会看到斗鸡眼，尾巴被戳会缩一下。打满 500 字就能攒一根猫条。想换个搭子时，两只猫会自己来交班。
- **把桌面布置成喜欢的样子。** 绘本手绘和极简原生都支持自动日夜。可以换键盘、鼠标、触控板、数位板、手柄、耳机和猫牌，也可以指定让猫咪用尾巴拍哪些键。
- **皮肤 DIY 工坊**能把自家猫咪请上桌面。导入照片、去掉背景、调整部件，再挑几个动作试演。满意后可以立即上桌，也可以导出 `.budingcat` 分享给朋友。
- **让 AI 编程搭子报个信。** 在「AI & 直播」里复制 MCP 配置或同步任务 Hook。工作、思考、等待、完成和出错时，猫咪会用彩色气泡和表情提醒你。直播时可把透明背景的猫咪添加到 OBS。
- **听得见的小动作。** 键鼠和呼噜音效可以单独开关。想安静工作时，点小屋顶部的静音按钮即可。

![皮肤 DIY 工坊，可调整部件并实时试演](docs/images/diy-workshop.webp)

![绘本与原生风格下的 AI 状态气泡](docs/images/agent-status.webp)

## 下载与安装

从 [GitHub Releases](https://github.com/Yooukun/BudingCat/releases) 下载适合你电脑的文件。

### macOS（Apple 芯片）

解压 `BudingCat-0.2.0-macOS-arm64.zip`，把 BudingCat 拖到「应用程序」并打开。首次使用需要两项权限。

1. 打开「系统设置 → 隐私与安全性 → 辅助功能」，允许 BudingCat。
2. 回到「隐私与安全性 → 输入监控」，允许 BudingCat，然后退出并重新打开应用。

可以在小屋的「系统设置」查看输入监控状态。

### Windows（x64）

运行 `BudingCat_0.2.0_x64-setup.exe`，按安装向导完成安装。如果以管理员权限运行的游戏里猫咪收不到键鼠输入，可以从小屋的「系统设置」选择「以管理员身份重启」。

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

## 开源协议与版权

Copyright (c) 2026 XANDER NG

BudingCat 的程序代码采用 [GNU 通用公共许可证第 3 版（GPLv3）](LICENSE)。感谢 **KuroCat** 及其贡献者为这只小猫打下基础。KuroCat 上游代码和 Mechvibes 的 18 个键盘音频保留原始 MIT 许可。第三方来源和完整条款见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

BudingCat 的品牌、应用图标与 Logo、布丁／蛋卷／蛋仔的官方原创美术，以及原创录音 `tail_poke_yowl.mp3` 由 XANDER NG 保留全部版权。这些素材仅限随 BudingCat 官方软件分发及个人非商业使用。单独商用、二次分发或用于其他软件和衍生作品，须取得书面授权。

欢迎用 DIY 工坊和 [开放皮肤格式](docs/budingcat-v2.md) 制作、导出和分享你有权使用的素材。
