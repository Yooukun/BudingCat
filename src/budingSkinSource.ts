import { ACTOR_SPACE, budingAssetPaths, parseBudingManifest, type BudingManifest } from './budingSkin';
import type { CatSkinConfig } from './catSkins';
import type { BudingPoint } from './budingTexture';

export interface BudingSkinSource {
  manifest: BudingManifest;
  url: (path: string) => string;
}

const manifests = import.meta.glob<unknown>('./assets/skins/*/manifest.json', { eager: true, import: 'default' });
const urls = import.meta.glob<string>('./assets/skins/**/*.{png,webp}', { eager: true, import: 'default', query: '?url' });

export function builtinSkin(id: string): BudingSkinSource | undefined {
  const directory = `./assets/skins/${id}`;
  const raw = manifests[`${directory}/manifest.json`];
  if (!raw) return;
  const manifest = parseBudingManifest(raw);
  return { manifest, url: path => urls[`${directory}/${path}`] };
}

export function isPaintedCat(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(manifests, `./assets/skins/${id}/manifest.json`);
}

export function resolvePackSkin(cat: CatSkinConfig): BudingSkinSource | undefined {
  if (cat.skinPack) {
    const { files } = cat.skinPack;
    const manifest = parseBudingManifest(cat.skinPack.manifest);
    if (manifest.id !== cat.id || !budingAssetPaths(manifest).every(path => typeof files[path] === 'string')) {
      throw new Error('BudingCat package files do not match the catalog');
    }
    return { manifest, url: path => `data:image/${path.endsWith('.png') ? 'png' : 'webp'};base64,${files[path]}` };
  }
  if (cat.builtin) return builtinSkin(cat.id);
}

export function actorSpace(manifest: BudingManifest) {
  const { canvas } = manifest;
  const scale = Math.min(ACTOR_SPACE.width / canvas.width, ACTOR_SPACE.height / canvas.height);
  const x = ACTOR_SPACE.centerX - canvas.centerX * scale;
  const y = ACTOR_SPACE.footY - canvas.footY * scale;
  const position = (p: BudingPoint) => ({ x: p.x * scale + x, y: p.y * scale + y });
  return { scale, x, y, position };
}

export function readLayer(url: string): Promise<HTMLImageElement> {
  if (!url) return Promise.reject(new Error('Missing BudingCat texture'));
  const image = new Image();
  image.src = url;
  return image.decode().then(() => image);
}
