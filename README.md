# BudingCat

*A lightweight 2D desktop cat for macOS and Windows.*

布丁、蛋卷、蛋仔会坐在你的桌面上，陪你敲键盘、玩手柄，也会在 AI 完成任务时眯眼庆祝。BudingCat 使用统一的 2D 分层角色引擎，支持 **macOS Apple 芯片**和 **Windows x64**。

![BudingCat 小屋，展示猫窝互动、外设装扮、联动与系统设置](docs/images/budingcat-house.webp)

## 小屋里有什么

- **三只原创猫咪**。在 600×540 的「BudingCat 小屋」里换班、投喂和设置桌宠。五个常用页面无需滚动即可浏览。默认是暖色绘本风，也可以切换清爽原生风和自动日夜主题。
- **打字攒猫条**。每累计 500 个有效输入字符会得到一根猫条。输入内容不被用于攒猫条记录。来回摸头会让猫咪露出弯月笑眼，还能听见渐起渐落的呼噜。
- **外设随心搭配**。键盘有奶油布丁、露营款和 MacBook，鼠标有樱花粉和 BC 竞技白黑，手柄有 XBE 和 DSE。也支持触控板、数位板、耳机和 `desk-skins/` 外设皮肤扩展。
- **AI 状态与直播**。通过本机 MCP 或 Hook 接收任务事件，默认端口为 `27431`。自绘 SVG 气泡显示工作、思考、等待、完成或错误，猫咪也会随状态改变动作。OBS 浏览器源默认端口为 `27432`，可使用透明背景。

![AI 状态对照，展示日间绘本与夜间原生的语义彩色气泡](docs/images/agent-status.webp)

## 做一只自己的猫

打开「皮肤 DIY 工坊」，按四步完成 **导入和去底、拆分图层、试演校准、导出**。滚轮缩放和抓手平移支持近距离修边。高对比遮罩让肩线、尾根和爪形更容易看清，左右眼皮可分别吸取毛色。单层 PNG 可导出到绘图软件精修再替换。最后一键导出 [`.budingcat` v2 皮肤包](docs/budingcat-v2.md)，也可以直接导入桌面试演。

![皮肤 DIY 工坊，显示遮罩、锚点与实时动作预览](docs/images/diy-workshop.webp)

## 下载与安装

在 [Releases](https://github.com/Yooukun/BudingCat/releases) 获取对应的正式包。仓库处于私有阶段时，需使用有访问权限的 GitHub 账户登录。

- **macOS Apple 芯片**。解压 `BudingCat-0.2.0-macOS-arm64.zip`，将 `BudingCat.app` 拖到「应用程序」。要让桌宠跟随键鼠，请在「系统设置 → 隐私与安全性」中为 BudingCat 开启辅助功能和输入监控，再重新启动应用。小屋里的输入监控诊断可以查看权限状态。
- **Windows x64**。运行 `BudingCat_0.2.0_x64-setup.exe`，按安装向导操作。需要 WebView2 Runtime。如果游戏以管理员权限运行且桌宠接收不到输入，可从「系统设置」使用「以管理员身份重启」。
- **检查更新**。「系统设置」底部可手动检查并打开 Release 下载页。应用启动后也会静默查询一次。仓库私有或网络不可用时，应用会等待下次检查，无需输入 GitHub 凭据。

## 从源码开发

准备 Node.js 22、Rust stable 和 Tauri 2 对应平台的原生构建工具。

```sh
npm ci
npm run tauri:dev
npm run build
node --test scripts/test-*.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

使用 `npm run tauri:build:mac` 在 Apple Silicon Mac 上生成固定身份签名包。签名时参照[公开签名要求](scripts/macos-signing.requirement)。在 Windows 上使用 `npm run tauri:build -- --bundles nsis -- --locked` 构建安装包。

## 版权与致谢

Copyright (c) 2026 XANDER NG。BudingCat 按 [MIT License](LICENSE) 开源，感谢上游 **KuroCat** 及其贡献者。原项目的 MIT 许可声明保留在许可证中。第三方代码和音频来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
