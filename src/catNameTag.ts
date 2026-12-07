export type CollarColorId = 'none' | 'red' | 'blue' | 'pink' | 'green';
export type NameTagMaterial = 'silver' | 'gold' | 'rose' | 'cobalt' | 'obsidian' | 'cream' | 'crimson';
export type NameTagStrap = 'red' | 'blue' | 'caramel' | 'pink' | 'green' | 'black' | 'steelchain' | 'chain';
export type NameTagShape = 'cat' | 'fish';
export type NameTagSize = 'compact' | 'standard' | 'large';
export type NameTagFontStyle = 'rounded' | 'pixel' | 'serif' | 'hand';

export interface CatNameTagConfig {
  enabled: boolean;
  collarEnabled?: boolean;
  name: string;
  material: NameTagMaterial;
  shape: NameTagShape;
  strap: NameTagStrap;
  withBell: boolean;
  size: NameTagSize;
  fontStyle: NameTagFontStyle;
  showPawIcon: boolean;
}

export interface CatNameTagEntry {
  hidden?: boolean;
  name: string;
  material: NameTagMaterial;
  shape: NameTagShape;
}

export type CatNameTagMap = Record<string, CatNameTagEntry>;

export const DEFAULT_CAT_TAG_NAMES: Record<string, string> = {
  buding: '布丁',
  danjuan: '蛋卷',
  danzai: '蛋仔',
};

export const DEFAULT_CAT_TAG_NAMES_EN: Record<string, string> = {
  buding: 'Buding',
  danjuan: 'Danjuan',
  danzai: 'Danzai',
};

export function isChineseTagLocale(locale?: string | null): boolean {
  let raw = (locale || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') {
    if (typeof document !== 'undefined' && document.documentElement?.lang) {
      raw = document.documentElement.lang;
    } else if (typeof navigator !== 'undefined') {
      raw = navigator.languages?.[0] || navigator.language || '';
    }
  }
  const primary = raw.replace(/_/g, '-').toLowerCase().split('-')[0];
  return primary === 'zh';
}

export const DEFAULT_CAT_NAME_TAG: CatNameTagConfig = {
  enabled: false,
  name: 'Buding',
  material: 'silver',
  shape: 'cat',
  strap: 'red',
  withBell: true,
  size: 'standard',
  fontStyle: 'rounded',
  showPawIcon: false,
};

export interface NameTagMaterialPalette {
  id: NameTagMaterial;
  label: string;
  baseTop: string;
  baseMid: string;
  baseBottom: string;
  rimColor: string;
  rimHighlight: string;
  borderColor: string;
  textColor: string;
  textOutlineColor: string;
  pawColor: string;
  ringColor: string;
  isDarkFace: boolean;
  specStrength: number;
  rimStrength: number;
  specPower: number;
  grainKind: 'brushed' | 'enamel';
}

export const NAME_TAG_MATERIALS: Record<NameTagMaterial, NameTagMaterialPalette> = {
  gold: {
    id: 'gold',
    label: '香槟雾金',
    baseTop: '#fae8b2',
    baseMid: '#e4c574',
    baseBottom: '#c6a24b',
    rimColor: '#b38e36',
    rimHighlight: '#fff6d6',
    borderColor: 'rgba(104, 72, 18, 0.40)',
    textColor: '#120a02',
    textOutlineColor: 'rgba(255, 248, 224, 0.68)',
    pawColor: 'rgba(54, 32, 6, 0.74)',
    ringColor: '#dfb14a',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.28,
    specPower: 34,
    grainKind: 'brushed',
  },
  silver: {
    id: 'silver',
    label: '拉丝钛钢银',
    baseTop: '#f8fbff',
    baseMid: '#dce4ef',
    baseBottom: '#bcc6d6',
    rimColor: '#919db0',
    rimHighlight: '#ffffff',
    borderColor: 'rgba(38, 48, 64, 0.42)',
    textColor: '#090d14',
    textOutlineColor: 'rgba(255, 255, 255, 0.84)',
    pawColor: 'rgba(24, 34, 50, 0.72)',
    ringColor: '#cfd8e4',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.28,
    specPower: 36,
    grainKind: 'brushed',
  },
  rose: {
    id: 'rose',
    label: '雾面玫瑰金',
    baseTop: '#f4d8d2',
    baseMid: '#ddb2a9',
    baseBottom: '#bd8d83',
    rimColor: '#a8776d',
    rimHighlight: '#fff0ec',
    borderColor: 'rgba(98, 52, 44, 0.38)',
    textColor: '#180907',
    textOutlineColor: 'rgba(255, 242, 238, 0.68)',
    pawColor: 'rgba(66, 30, 24, 0.74)',
    ringColor: '#d9a499',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.28,
    specPower: 36,
    grainKind: 'brushed',
  },
  cobalt: {
    id: 'cobalt',
    label: '电镀宝石蓝',
    baseTop: '#3e6ee8',
    baseMid: '#2349ba',
    baseBottom: '#15318a',
    rimColor: '#2950bd',
    rimHighlight: '#9ec0ff',
    borderColor: 'rgba(220, 234, 255, 0.48)',
    textColor: '#ffffff',
    textOutlineColor: 'rgba(8, 20, 64, 0.85)',
    pawColor: 'rgba(232, 242, 255, 0.88)',
    ringColor: '#cfd8e4',
    isDarkFace: true,
    specStrength: 0.40,
    rimStrength: 0.30,
    specPower: 42,
    grainKind: 'brushed',
  },
  obsidian: {
    id: 'obsidian',
    label: '战术黑钛',
    baseTop: '#2c313b',
    baseMid: '#1b1f27',
    baseBottom: '#101319',
    rimColor: '#565f70',
    rimHighlight: '#c6d0e0',
    borderColor: 'rgba(218, 226, 240, 0.56)',
    textColor: '#f5f8ff',
    textOutlineColor: 'rgba(0, 0, 0, 0.90)',
    pawColor: 'rgba(226, 234, 248, 0.84)',
    ringColor: '#8d98ab',
    isDarkFace: true,
    specStrength: 0.34,
    rimStrength: 0.26,
    specPower: 42,
    grainKind: 'brushed',
  },
  cream: {
    id: 'cream',
    label: '奶油滴胶',
    baseTop: '#ffffff',
    baseMid: '#fcf7ec',
    baseBottom: '#f2e8d4',
    rimColor: '#d8af54',
    rimHighlight: '#fff6d8',
    borderColor: 'rgba(196, 152, 62, 0.68)',
    textColor: '#120e0b',
    textOutlineColor: 'rgba(255, 255, 255, 0.88)',
    pawColor: 'rgba(180, 114, 46, 0.85)',
    ringColor: '#dfb44c',
    isDarkFace: false,
    specStrength: 0.36,
    rimStrength: 0.24,
    specPower: 52,
    grainKind: 'enamel',
  },
  crimson: {
    id: 'crimson',
    label: '朱砂烤漆',
    baseTop: '#d63e32',
    baseMid: '#b5251c',
    baseBottom: '#881611',
    rimColor: '#e5bc5c',
    rimHighlight: '#ffeeb8',
    borderColor: 'rgba(252, 222, 146, 0.76)',
    textColor: '#fff8e2',
    textOutlineColor: 'rgba(64, 8, 6, 0.85)',
    pawColor: 'rgba(255, 234, 172, 0.88)',
    ringColor: '#e2b858',
    isDarkFace: true,
    specStrength: 0.38,
    rimStrength: 0.26,
    specPower: 54,
    grainKind: 'enamel',
  },
};

export interface NameTagStrapStyle {
  id: NameTagStrap;
  label: string;
  color: string;
  edgeColor: string;
  isChain?: boolean;
  chainColor?: string;
  chainHighlight?: string;
}

export const NAME_TAG_STRAPS: Record<NameTagStrap, NameTagStrapStyle> = {
  red: { id: 'red', label: '朱砂红', color: '#c9382e', edgeColor: '#8d1f18' },
  blue: { id: 'blue', label: '雾霾蓝', color: '#477cc0', edgeColor: '#2b548a' },
  caramel: { id: 'caramel', label: '焦糖小皮', color: '#b56a35', edgeColor: '#7a421b' },
  pink: { id: 'pink', label: '樱花粉', color: '#e47c99', edgeColor: '#b5506d' },
  green: { id: 'green', label: '松叶绿', color: '#458f5f', edgeColor: '#2a613d' },
  black: { id: 'black', label: '曜石黑', color: '#242730', edgeColor: '#0f1116' },
  steelchain: {
    id: 'steelchain',
    label: '银色钢珠链',
    color: '#cfd8e4',
    edgeColor: '#7c8799',
    isChain: true,
    chainColor: '#cfd8e4',
    chainHighlight: '#ffffff',
  },
  chain: {
    id: 'chain',
    label: '细金珠链',
    color: '#e2b855',
    edgeColor: '#a87f24',
    isChain: true,
    chainColor: '#e4bd5c',
    chainHighlight: '#fff6d4',
  },
};

export const NAME_TAG_SIZE_SCALE: Record<NameTagSize, number> = {
  compact: 0.86,
  standard: 1.0,
  large: 1.18,
};

export function sanitizeTagName(raw: string): string {
  const trimmed = (raw || '').trim().replace(/\s+/g, ' ');
  return Array.from(trimmed).slice(0, 8).join('');
}

export function isNameTagMaterial(raw: string | null | undefined): raw is NameTagMaterial {
  return (
    raw === 'gold' ||
    raw === 'silver' ||
    raw === 'rose' ||
    raw === 'cobalt' ||
    raw === 'obsidian' ||
    raw === 'cream' ||
    raw === 'crimson'
  );
}

export function normalizeNameTagMaterial(raw: string | null | undefined): NameTagMaterial {
  const norm = raw?.trim().toLowerCase();
  return isNameTagMaterial(norm) ? norm : 'silver';
}

export function getDefaultCatTagName(
  catId: string | undefined,
  customCatName?: string,
  builtin = true,
  locale?: string | null,
): string {
  const id = (catId || 'buding').trim();
  const table = isChineseTagLocale(locale) ? DEFAULT_CAT_TAG_NAMES : DEFAULT_CAT_TAG_NAMES_EN;
  if (Object.prototype.hasOwnProperty.call(table, id)) {
    return table[id];
  }
  if (!builtin && customCatName) {
    return sanitizeTagName(customCatName);
  }
  return '';
}

export function resolveCatNameTagEntry(
  catId: string | undefined,
  catNameTags: CatNameTagMap | undefined,
  customCatName?: string,
  builtin = true,
  locale?: string | null,
): CatNameTagEntry {
  const id = (catId || 'buding').trim();
  const saved =
    catNameTags && Object.prototype.hasOwnProperty.call(catNameTags, id)
      ? catNameTags[id]
      : undefined;
  if (saved) {
    return {
      hidden: saved.hidden === true,
      name: sanitizeTagName(saved.name ?? ''),
      material: normalizeNameTagMaterial(saved.material),
      shape: saved.shape === 'fish' ? 'fish' : 'cat',
    };
  }
  return {
    name: getDefaultCatTagName(id, customCatName, builtin, locale),
    material: 'silver',
    shape: 'cat',
  };
}

export function buildNameTagConfigForCat(opts: {
  catId: string | undefined;
  customCatName?: string;
  builtin?: boolean;
  collarColor: string | undefined;
  catNameTags: CatNameTagMap | undefined;
  overrideName?: string | null;
  overrideMaterial?: NameTagMaterial | null;
  locale?: string | null;
}): CatNameTagConfig {
  const id = (opts.catId || 'buding').trim();
  const entry = resolveCatNameTagEntry(
    id,
    opts.catNameTags,
    opts.customCatName,
    opts.builtin !== false,
    opts.locale,
  );
  const resolvedName =
    opts.overrideName !== undefined && opts.overrideName !== null
      ? sanitizeTagName(opts.overrideName)
      : entry.name;
  const resolvedMat = opts.overrideMaterial ?? entry.material;
  const collar =
    opts.collarColor === 'red' ||
    opts.collarColor === 'blue' ||
    opts.collarColor === 'pink' ||
    opts.collarColor === 'green'
      ? opts.collarColor
      : 'none';
  const collarEnabled = collar !== 'none';
  const enabled = collarEnabled && !entry.hidden && resolvedName.length > 0;
  return {
    enabled,
    collarEnabled,
    name: resolvedName,
    material: resolvedMat,
    shape: entry.shape,
    strap: collar !== 'none' ? collar : 'red',
    withBell: true,
    size: 'standard',
    fontStyle: 'rounded',
    showPawIcon: false,
  };
}

export function getTagFontFamily(style: NameTagFontStyle): string {
  switch (style) {
    case 'pixel':
      return '"Consolas", "JetBrains Mono", "Courier New", "Microsoft YaHei UI", monospace';
    case 'serif':
      return '"Noto Serif SC", "Songti SC", "SimSun", Georgia, serif';
    case 'hand':
      return '"YouYuan", "PingFang SC", "KaiTi", "Microsoft YaHei UI", sans-serif';
    case 'rounded':
    default:
      return '"PingFang SC", "Microsoft YaHei UI", "Hiragino Sans GB", "Segoe UI", system-ui, sans-serif';
  }
}

export function drawMiniPawVector(
  g: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  color: string,
): void {
  g.save();
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(cx, cy + r * 0.28, r * 0.62, r * 0.46, 0, 0, Math.PI * 2);
  g.fill();
  const toes: Array<[number, number, number, number, number]> = [
    [-0.64, -0.22, 0.24, 0.30, -0.35],
    [-0.22, -0.52, 0.24, 0.32, -0.10],
    [0.22, -0.52, 0.24, 0.32, 0.10],
    [0.64, -0.22, 0.24, 0.30, 0.35],
  ];
  for (const [tx, ty, rx, ry, rot] of toes) {
    g.beginPath();
    g.ellipse(cx + tx * r, cy + ty * r, rx * r, ry * r, rot, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

export function drawEngravedTextFitted(
  g: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  maxWidth: number,
  maxFontPx: number,
  minFontPx: number,
  fontStyle: NameTagFontStyle,
  pal: NameTagMaterialPalette,
  weight = 700,
): number {
  const family = getTagFontFamily(fontStyle);
  const display = text || 'Buding';
  const effectiveWeight = Math.min(weight, 700);

  let fontPx = maxFontPx;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  while (fontPx > minFontPx) {
    g.font = `${effectiveWeight} ${fontPx}px ${family}`;
    if (g.measureText(display).width <= maxWidth) break;
    fontPx = Math.max(minFontPx, fontPx - 0.5);
  }
  g.font = `${effectiveWeight} ${fontPx}px ${family}`;
  g.lineJoin = 'round';
  g.lineCap = 'round';

  g.strokeStyle = pal.textOutlineColor;
  g.lineWidth = Math.max(0.55, Math.min(1.15, fontPx * 0.085));
  g.strokeText(display, cx, cy + fontPx * 0.03, maxWidth);
  g.fillStyle = pal.textColor;
  g.fillText(display, cx, cy, maxWidth);
  return fontPx;
}
