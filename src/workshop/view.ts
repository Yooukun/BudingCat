import { t } from '../i18n';
import { EXTRA_NAMES } from './document';
import { EXPRESSIONS, POSES } from './preview';

export const STEPS = ['导入与去底', '拆件与修补', '试演与微调', '体检与导出'] as const;
export const LAYER_NAMES = { torso: '躯干', leftArm: '左前臂', rightArm: '右前臂', tail: '尾巴' } as const;
export const TOOL_NAMES = {
  anchor: '移动锚点', magic: '背景魔棒', erase: '擦除背景', restore: '恢复原图',
  addMask: '增加遮罩', eraseMask: '擦除遮罩', stamp: '仿制图章', blend: '柔边融合', lid: '眼皮吸管', hand: '抓手',
} as const;
export type Tool = keyof typeof TOOL_NAMES;
export const toolHints: Record<Tool, string> = {
  anchor: '拖动圆点校准肩、爪、耳顶和尾骨。眼眶有两个半径手柄与一个倾角手柄。',
  magic: '点选背景颜色。可多次点选不同色块，用容差限制相近颜色。',
  erase: '拖动笔刷擦除背景。可用恢复原图笔刷补回毛边。',
  restore: '拖动笔刷恢复导入图像的像素。',
  addMask: '为选中的前臂或尾巴添加遮罩。松手后更新提取结果。',
  eraseMask: '从选中的部件遮罩中擦除像素，躯干会保留这部分。',
  stamp: '按住 Alt / Option 点取毛纹，然后用柔边笔刷涂在待修补的胸腹。',
  blend: '沿胸腹接缝轻刷，融合邻近毛纹。',
  lid: '点取所选眼睛附近的一小块纯毛色。',
  hand: '按住左键拖动画布，继续编辑时可切回其他工具。',
};
const stepNotes = ['读入图片或皮肤包', '编辑部件遮罩和锚点', '检查爪位与表情', '预检格式并保存'];
const buttons = (rows: object, attr: string) => Object.entries(rows).map(([key, label]) =>
  `<button type="button" data-${attr}="${key}" ${attr === 'pose' && key === 'handover' ? 'data-i18n="menu.handover"' : ''} aria-pressed="false">${label}</button>`).join('');
const range = (id: string, label: string, min: number, max: number, value: number, step = 1) =>
  `<label class="range"><span>${label}<output for="${id}">${value}</output></span><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}"></label>`;

const eyes = () => `<div class="lid-cards">${['左眼', '右眼'].map((label, i) => `
  <div class="lid-card">
    <b>${label}眼皮</b>
    <label class="lid-swatch"><input type="color" data-lid-color="${i}" value="#b87f55" aria-label="${label}眼皮调色盘"><output data-lid-hex="${i}">#B87F55</output></label>
    <button type="button" data-pick-lid="${i}" aria-pressed="false">吸取${label}</button>
  </div>`).join('')}</div>
  <button type="button" class="sample-lids" data-sample-lids>自动吸取双眼</button>`;

export function workshopMarkup() { return `
<header class="top">
  <div class="wordmark"><p>BudingCat</p><h1>皮肤 DIY 工坊</h1></div>
  <div class="header-actions">
    <button type="button" id="help-toggle" aria-expanded="false" aria-controls="workshop-guide">? 操作指引</button>
    <button type="button" id="always-on-top" aria-pressed="false">📌 置顶</button>
    <button type="button" id="undo" title="Cmd/Ctrl+Z" disabled>撤销 (0)</button>
    <button type="button" id="redo" title="Cmd/Ctrl+Shift+Z 或 Ctrl+Y" disabled>重做 (0)</button>
    <label class="select-label">风格<select id="ui-style"><option value="storybook">绘本手绘</option><option value="native">极简原生</option></select></label>
    <button type="button" id="ui-mode" aria-pressed="false">夜间模式</button>
  </div>
</header>
<div class="workspace">
  <aside class="sidebar" aria-label="制作步骤与工具箱">
    <nav class="steps" aria-label="四步制作">${STEPS.map((name, i) => `
      <button type="button" data-step="${i+1}"><span class="step-index">${i+1}</span>
      <span><b>${name}</b><small>${stepNotes[i]}</small></span></button>`).join('')}
    </nav>
    <section class="panel toolbox" data-tools="1">
      <h2>导入与去底</h2>
      <button type="button" class="primary wide" id="pick-file">选择图片或皮肤包</button>
      <input id="source-file" type="file" accept=".png,.jpg,.jpeg,.webp,.budingcat,image/png,image/jpeg,image/webp,application/zip" hidden>
      <div class="tool-grid">${buttons({ magic: '背景魔棒', erase: '橡皮擦', restore: '恢复笔刷' },'tool')}</div>
      ${range('tolerance','去底容差',4,92,30)}
      <div class="tool-grid"><button type="button" id="auto-background">边缘去底</button><button type="button" id="clean-islands">清理杂点</button><button type="button" id="defringe">去除白边</button></div>
      <details><summary>画布对齐</summary>
        ${range('fit-scale','尺寸',60,135,100)}
        ${range('fit-x','水平偏移',-75,75,0)}
        ${range('fit-y','垂直偏移',-50,36,0)}
      </details>
    </section>
    <section class="panel toolbox" data-tools="2" hidden>
      <h2>拆件与修补工具</h2>
      <button type="button" class="primary wide" id="auto-split">自动初拆与补底</button>
      <div class="tool-grid">${buttons({ anchor: '移动锚点', addMask: '增加遮罩', eraseMask: '擦除遮罩', stamp: '仿制图章', blend: '柔边融合' }, 'tool')}</div>
      <label class="field">编辑部件<select id="part"><option value="leftArm">左臂</option><option value="rightArm">右臂</option><option value="tail">尾巴</option></select></label>
      <div class="checks"><label><input id="generic-paws" type="checkbox">自动吸色通用前爪</label><label><input id="generic-tail" type="checkbox">自动吸色通用尾巴</label></div>
      ${eyes()}
    </section>
    <section class="panel toolbox" data-tools="3" hidden>
      <h2>动作微调</h2>
      <p>从右侧选择姿势，再调整肩部、前臂和外设贴合。</p>
      <button class="wide" type="button" data-jump="2">回到拆件画布</button>
    </section>
    <section class="panel toolbox" data-tools="4" hidden>
      <h2>打包与上桌</h2>
      <label class="field">角色名<input type="text" id="skin-name" maxlength="40" placeholder="我的猫"></label>
      <label class="field">角色 ID<input type="text" id="skin-id" maxlength="36" autocapitalize="none" spellcheck="false" placeholder="my-cat"></label>
      <label class="check"><input type="checkbox" id="replace-existing">覆盖同 ID 已安装角色</label>
      <button class="primary wide" type="button" id="export-skin">导出 .budingcat</button>
      <button class="wide" type="button" id="activate-skin">导入并切换到桌面</button>
      <p id="native-note" hidden>浏览器可导出文件，上桌请使用桌面工坊。</p>
    </section>
    <section class="panel toolbox brush" id="brush-controls">
      <h2>笔刷设置</h2>
      ${range('brush-size','笔刷直径',1,48,8)}
      ${range('brush-feather','柔边',5,100,30)}
    </section>
  </aside>
  <section class="editor-column" aria-label="分层校准">
    <div class="column-head"><div><h2>分层校准画布</h2><small id="source-label">可拖入 PNG、JPG、WebP 或 .budingcat</small></div>
      <div class="segmented" aria-label="画布显示">${buttons({ source: '原图', masks: '遮罩', torso: '躯干', part: '部件' }, 'view')}</div>
    </div>
    <div class="canvas-toolbar">
      <div class="segmented" aria-label="画布缩放">
        <button id="zoom-out" type="button" aria-label="缩小画布">−</button><output id="zoom-value" aria-label="缩放比例">100%</output>
        <button id="zoom-in" type="button" aria-label="放大画布">+</button><button id="zoom-reset" type="button" title="Cmd/Ctrl+0">复位视图</button><button type="button" data-tool="hand" aria-pressed="false" title="H">抓手 (H)</button>
      </div>
      <div class="segmented" aria-label="单层 PNG 文件">
        <select id="core-layer" aria-label="核心图层">${Object.entries(LAYER_NAMES).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select>
        <button id="export-layer" type="button">导出 PNG</button><button id="replace-layer" type="button">替换 PNG</button>
        <input id="layer-file" type="file" accept="image/png,.png" hidden>
      </div>
    </div>
    <div id="editor-surface" class="editor-surface">
      <canvas id="edit-canvas" width="840" height="880" tabindex="0" aria-label="角色画布，可拖动锚点和编辑部件遮罩" aria-describedby="view-hint"></canvas>
      <button type="button" id="editor-empty" class="empty"><span class="empty-mark" aria-hidden="true">＋</span><b>导入一张端坐猫咪图片</b><span>支持拖入、点击或 Cmd/Ctrl+V 粘贴图片</span><span class="empty-picker">浏览本地文件</span></button>
      <output id="lid-sampler" class="lid-sampler" hidden><i></i><span></span></output>
      <div id="drop-hint" class="drop-hint" aria-hidden="true" hidden>松手即可导入</div>
    </div>
    <div class="legend"><span id="view-hint">双指平移 · Ctrl/Cmd + 滚轮缩放</span><span class="dot eyes"></span>眼眶<span class="dot arms"></span>肩与前爪<span class="dot tail"></span>尾骨
      <label id="dim-source-label" hidden><input type="checkbox" id="dim-source" checked>压暗原图</label>
      <label><input type="checkbox" id="show-anchors" checked>显示锚点</label></div>
    <p id="tool-tip" class="tip"></p>
    <section id="workshop-guide" class="panel guide" aria-labelledby="guide-title" hidden>
      <div><h2 id="guide-title">操作指引</h2><button type="button" id="guide-close">收起指引</button></div>
      <ul>
        <li><b>导入去底</b> 拖入、点击 ＋ 或 Cmd/Ctrl+V 粘贴。</li>
        <li><b>拆件校准</b> 让蓝色椭圆刚好框住整只眼睛，即可跟踪瞳孔与眨眼。按 [ / ] 调笔刷直径。</li>
        <li><b>放大试演</b> Space 拖动或 H 抓手，双指滑动平移，双指捏合或 Cmd/Ctrl+滚轮缩放，Cmd/Ctrl+0 复位。</li>
        <li><b>体检导出</b> Cmd/Ctrl+Z 撤销，Cmd/Ctrl+Shift+Z 或 Ctrl+Y 重做。</li>
      </ul>
    </section>
    <section class="panel health" id="health" hidden><h2>导出体检</h2><ul id="health-checks"></ul></section>
  </section>
  <aside class="preview-column" aria-label="实时试演">
    <div class="column-head"><div><h2>实时试演</h2><small id="preview-status">使用与桌面相同的渲染引擎</small></div>
      <div class="segmented" aria-label="试演缩放"><button type="button" data-preview-zoom="1" aria-pressed="true">1×</button><button type="button" data-preview-zoom="1.5" aria-pressed="false">1.5×</button></div></div>
    <div class="preview-scene"><canvas id="preview-canvas" aria-label="实时猫咪动作试演舞台"></canvas></div>
    <section class="panel motions"><h2>逐姿势体检</h2><div class="pose-grid">${buttons({ ...POSES, handover: t('menu.handover') }, 'pose')}</div>
      <details><summary>表情与眨眼</summary><div class="pose-grid">${buttons(EXPRESSIONS, 'pose')}</div></details>
    </section>
    <section class="panel tuning">
      <h2>骨骼与外设贴合</h2>
      ${range('shoulder-blend','肩部羽化',0,60,8)}
      ${range('arm-width','前臂宽度',45,155,90)}
      ${range('lean-bias','身体靠向外设',0,52,21)}
      ${range('wide-lean','宽键盘靠近幅度',0,62,32)}
      ${range('phones-y','耳机位置',20,300,141)}
      <div class="preview-lids">${eyes()}</div>
    </section>
    <details class="panel extras"><summary>精细增强层</summary><div class="extras-list">${Object.entries(EXTRA_NAMES).map(([id,name]) => `
      <div><label>${name}<input type="file" data-extra="${id}" accept="image/png,image/webp"></label><button type="button" data-remove-extra="${id}" disabled aria-label="移除${name}">移除</button></div>`).join('')}</div>
    </details>
  </aside>
</div>
<footer class="footer"><span id="status" role="status" aria-live="polite"></span><button type="button" id="next-step">下一步</button></footer>
`; }
