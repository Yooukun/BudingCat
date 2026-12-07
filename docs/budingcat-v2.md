# BudingCat v2 皮肤包

`.budingcat` 是标准 ZIP。ZIP 根目录放 `manifest.json`，`schemaVersion` 为 `2`。内置角色从 [src/assets/skins](../src/assets/skins) 下同结构的目录读取。可参考 [布丁的 manifest](../src/assets/skins/buding/manifest.json)。旧 `CharacterImage` 单图和锚点继续保存在角色目录，加载时生成分层部件并交给同一个 `BudingActor`。

| 字段 | 坐标与职责 |
| --- | --- |
| `canvas` | `width`、`height` 定义设计坐标，`centerX`、`footY` 是脚下工位锚点。渲染器等比适配 420×440 的角色坐标，桌面与 OBS 共享参考点。 |
| `head`、`eyes` | 记录耳顶和耳机落点。两只眼睛各有椭圆、瞳孔位移上限和邻近毛色的 `lidColor`。 |
| `arms` | 左右各有肩锚点、归位爪位和截面。`profile` 每行的 `y`、`left`、`right` 为纹理 UV，`radius` 为角色坐标下的半宽。外设偏移和 `leanBias` 使用设计坐标，`leanAngle` 使用弧度。 |
| `tail` | 从尾尖到尾根递增排列 `joints`，每行依次为 `[y, left, right]`。在 `shaftEndY` 标出可取样的完整尾段，`frontThreshold` 决定拍键时进入外设前层的时机。 |
| `layers` | 四个必填层为 `torso`、`leftArm`、`rightArm`、`tail`。躯干层保留头和后爪，补齐前肢移开后露出的胸腹。尾部使用和躯干同一画布，前臂各自使用紧凑纹理。 |
| `extras` | 可选 `sleep`、`happy`、`angry`、`scruff` 等表情或姿势帧。整身帧用同一画布，带完整姿势。缺少增强帧时由演员使用基础骨骼反馈。 |
| `preview` | 可选 `preview.webp` 或 `preview.png`。 |

`layers/` 和 `extras/` 中只放 manifest 引用的 PNG 或 WebP。单层最多 3 MiB、宽高各最多 4096，ZIP 最多 6 MiB，展开合计最多 8 MiB。

Tauri 命令和 MCP 工具共用 `validate_budingcat_zip`、`import_budingcat_zip`、`export_budingcat_zip`。JSON 参数及导出结果中的 `archive` 是标准 Base64 编码的 ZIP。校验返回 manifest。导入可指定 `activate` 和 `replace`，默认激活，遇到已存在 ID 时默认报错。导出接收角色 `id`。后端先校验 ZIP 目录、manifest、图像格式及大小，再写角色目录。
