<div align="center">
  <img src="src-tauri/icons/128x128.png" alt="BudingCat app icon" width="96">
  <h1>BudingCat</h1>
  <p><strong>A little cat to keep you company at your desk.</strong><br>一只陪你敲键盘的小猫。</p>
  <p>
    <a href="https://github.com/Yooukun/BudingCat/releases/tag/v0.2.0"><img alt="v0.2.0 Release" src="https://img.shields.io/badge/Release-v0.2.0-c87039"></a>
    <img alt="macOS Apple Silicon" src="https://img.shields.io/badge/macOS-Apple%20Silicon-54504b">
    <img alt="Windows x64" src="https://img.shields.io/badge/Windows-x64-54504b">
    <a href="LICENSE"><img alt="License GPLv3" src="https://img.shields.io/badge/License-GPLv3-63815e"></a>
  </p>
  <p><a href="README.md">简体中文</a> | <strong>English</strong></p>
  <img src="docs/images/budingcat-hero.gif" alt="Buding, Danjuan, and Danzai typing, popping up key bubbles, and tapping keys with their tails" width="920">
</div>

## Why I made BudingCat

I came across lots of adorable desktop pet apps recently and tried quite a few myself. All those original and custom cats are super cute—yet if you have a cat of your own, you know **nothing beats having your own cat on your desk**.

Bringing your own cat to the desktop used to be either out of reach or awkward in motion. Thanks to modern AI tools and the solid foundation built by open-source authors like **KuroCat** and **Mechvibes** (huge gratitude to all of them!), I finally got my own cats onto my desk.

Now I'm open-sourcing **BudingCat** together with a built-in **Skin DIY Workshop**:

- **For everyone**: Just upload a front-facing photo or drawing of your seated cat (any art style) and tweak it in the workshop for a natural desktop companion (I've tuned it as much as I can, and will keep improving it!).
- **For artists & makers**: You can also draw and upload separate PNG layers (torso, arms, tail) for even smoother animation.

Thanks for your love and support—hope you and your cat enjoy typing together!

## Features

### Three hand-drawn cats who type with you and take turns

Buding, Danjuan, and Danzai follow along as you use your keyboard, mouse, trackpad, tablet, or gamepad. Pet their heads for a purr, tap their noses to make them go cross-eyed, or poke a tail to get a look back. Earn a treat every 500 characters and watch two cats trade places when you switch. Typing, mouse sounds, and purring have separate controls.

### Storybook and Native styles, with key bubbles as you type

Style both the House and the workshop with **Storybook** or **Native**. Either can follow your system's light and dark appearance. **Key bubbles** appear beside the cat as you type, with readable letters and modifiers for demos and screen recordings. **AI status bubbles** can match the rest of the app or have a style of their own.

![Storybook and Native appearance settings and their key bubbles side by side](docs/images/ui-styles.webp)

![BudingCat House and desk accessories](docs/images/budingcat-house.webp)

### Bring your own cat to the desk with the Skin DIY Workshop

The four steps guide you through removing the background, separating and touching up parts, previewing motion, and checking the finished skin. Use three tail points for broad adjustments or turn on Fine Tail Controls for five points. Export and replace individual PNG layers for touch-ups in your drawing app. When you're happy with the result, put your cat on the desktop or share it as a `.budingcat` file.

![Workshop with three labeled tail points, the five-point toggle, and a live preview](docs/images/diy-workshop.webp)

### AI coding updates, password privacy, and a transparent OBS source

Copy an MCP config or sync task hooks from **AI & Live**. Sessions from Claude Code, Codex, Antigravity, and other tools can report work, thinking, waiting, completion, and errors through colorful **status bubbles** and cat expressions. Bubbles stack above the cat's face when several sessions report in. The cat closes its eyes when the system detects password entry. The built-in transparent page can be added directly to OBS.

![Six colorful Codex status bubbles in light and dark appearance](docs/images/agent-status.webp)

### Lightweight and local

Built with Rust and Tauri v2, BudingCat uses the system WebView. The desktop pet, interactions, and workshop work offline. BudingCat sends no telemetry and handles keystrokes, imported images, and skins on your device.

## Download and install

**Download only from this repository's [GitHub Releases](https://github.com/Yooukun/BudingCat/releases).** Each release lists SHA-256 checksums for the installers.

### macOS (Apple Silicon)

Unzip `BudingCat-0.2.0-macOS-arm64.zip`, drag BudingCat into Applications, and open it. The first launch needs two permissions.

1. Open **System Settings → Privacy & Security → Accessibility** and allow BudingCat.
2. In **Privacy & Security → Input Monitoring**, allow BudingCat, then quit and reopen the app.

You can check Input Monitoring status under **System** in the BudingCat House.

### Windows (x64)

Run `BudingCat_0.2.0_x64-setup.exe` and follow the installer. For games running with administrator privileges, select **Restart as administrator** in the House's **System** page if the cat misses keyboard or mouse input.

<details>
<summary>Installation and permissions FAQ</summary>

**macOS says the developer cannot be verified or the app is damaged**

The macOS app uses the project's own certificate and is not notarized by Apple. Download it again from the official release and check the ZIP's SHA-256. Once it matches, try Control-clicking the app and choosing **Open**, or choose **Open Anyway** under **System Settings → Privacy & Security**. If quarantine is still blocking the verified app, run the command below for BudingCat and reopen it. [Apple's guide to opening apps safely](https://support.apple.com/en-us/102445)

```sh
xattr -cr /Applications/BudingCat.app
```

**The cat stopped reacting to keystrokes after a macOS update to BudingCat**

Go to **System Settings → Privacy & Security → Input Monitoring / Accessibility**. Remove the old BudingCat entry, add the copy in Applications, allow it again, and restart the app.

**Windows shows a blue SmartScreen prompt**

Check the installer's source and checksum, then choose **More info → Run anyway**.

**Input stops working in a Windows game running as administrator**

Open **System** in the BudingCat House and choose **Restart as administrator**.

</details>

## Interactions and shortcuts

| What you do | What the cat does |
| --- | --- |
| Move the pointer back and forth on its head | Closes its eyes and purrs |
| Tap the tip of its nose | Goes cross-eyed and sneezes |
| Tap the tail | Tucks its tail and looks back |
| Drag the cat by its body | Lifts by the scruff so you can move it |
| Hold `Alt` (`⌥` on Mac) with click-through enabled | Temporarily brings back mouse interaction |
| `⌥⇧1`–`⌥⇧6` or `Alt+Shift+1`–`Alt+Shift+6` | Triggers happy, angry, nose boop, hearts, dizzy, or sleepy, in that order |
| Choose **Feed one treat** in the House | Move the tube to the cat's mouth and hold to squeeze. Right-click or press `Esc` to exit |

## Build from source

Install Node.js, stable Rust, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```sh
npm ci
npm run tauri:dev
npm run tauri:build
```

## Buy the Cats a Treat

BudingCat is free and open-source. If Buding, Danjuan, Danzai, or your own DIY cat keeps you good company while coding, feel free to buy them a treat via WeChat Pay below. Totally optional—every feature is free, and dropping a ⭐ Star already makes my day!

<div align="center"><img src="docs/images/sponsor-wechat.webp" alt="WeChat Pay appreciation code" width="200"></div>

## License, credits, and artwork rights

Copyright (c) 2026 XANDER NG

BudingCat's program code is licensed under the [GNU General Public License version 3 (GPLv3)](LICENSE). Thanks to **KuroCat** and its contributors for laying the groundwork. The upstream KuroCat code and the 18 Mechvibes keyboard sounds retain their original MIT licenses. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for credits and full terms.

XANDER NG reserves all rights to the BudingCat brand, app icon and logo, the official original artwork for Buding, Danjuan, and Danzai, and the original recording `tail_poke_yowl.mp3`. These assets may only be distributed with the official BudingCat software and used personally for non-commercial purposes. Standalone commercial use, redistribution, or use in other software or derivative works requires written permission.

[Issues](https://github.com/Yooukun/BudingCat/issues) and [PRs](https://github.com/Yooukun/BudingCat/pulls) are welcome. You can also make and share `.budingcat` skins using the DIY workshop and the [open skin format](docs/budingcat-v2.md) with artwork you have the rights to use.
