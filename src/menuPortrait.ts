import type { BudingManifest } from './budingSkin';
import { resolvePackSkin } from './budingSkinSource';
import type { CatSkinConfig } from './catSkins';
import { CHARACTER_IMAGE_SIZE, type CharacterImage } from './characterImage';
import { emotionIcon } from './uiIcons';

export interface FaceCrop { x: number; y: number; width: number; height: number }

// Boundaries measured on the official torso layers, in manifest coordinates.
const officialChin: Record<string, number> = { buding: 201, danjuan: 168, danzai: 189 };

export function manifestFaceCrop(manifest: BudingManifest, official = false): FaceCrop {
  const { head, eyes } = manifest;
  const eyeMidX = (eyes[0].ellipse[0] + eyes[1].ellipse[0]) / 2;
  const bottomEye = Math.max(eyes[0].ellipse[1], eyes[1].ellipse[1]);
  const half = Math.max(head.headWidth * .66, Math.abs(eyes[0].ellipse[0] - eyes[1].ellipse[0]) * 1.2);
  const top = head.earTopY - head.headWidth * .05;
  const chin = (official ? officialChin[manifest.id] : undefined) ?? bottomEye + head.headWidth * .43;
  return { x: (head.center.x + eyeMidX) / 2 - half, y: top, width: half * 2, height: chin - top };
}

export function legacyFaceCrop({ anchors }: CharacterImage): FaceCrop {
  const { leftEye, rightEye } = anchors;
  const distance = Math.max(.05, Math.abs(leftEye.x - rightEye.x));
  const top = Math.min(leftEye.y, rightEye.y) - distance * 1.65;
  const bottom = Math.max(leftEye.y, rightEye.y) + distance * .70;
  return { x: ((leftEye.x + rightEye.x) / 2 - distance * 1.52) * CHARACTER_IMAGE_SIZE,
    y: top * CHARACTER_IMAGE_SIZE, width: distance * 3.04 * CHARACTER_IMAGE_SIZE,
    height: (bottom - top) * CHARACTER_IMAGE_SIZE };
}

export function catPortrait(cat: CatSkinConfig): HTMLSpanElement {
  const frame = document.createElement('span');
  frame.className = 'cat-face-clip';
  // This is also the portrait for older procedural cats with no raster skin.
  frame.innerHTML = emotionIcon('happy');
  frame.style.color = cat.furColor || 'var(--m-border-strong)';
  let source;
  try { source = resolvePackSkin(cat); } catch { /* Unreadable texture leaves the procedural portrait available. */ }
  const url = source?.url(source.manifest.layers.torso) || (cat.image ? `data:image/png;base64,${cat.image.png}` : '');
  if (!url) return frame;

  const crop = source ? manifestFaceCrop(source.manifest, cat.builtin === true) : legacyFaceCrop(cat.image!);
  const canvas = source?.manifest.canvas ?? { width: CHARACTER_IMAGE_SIZE, height: CHARACTER_IMAGE_SIZE };
  const side = Math.max(crop.width, crop.height);
  frame.style.width = `${crop.width / side * 100}%`;
  frame.style.height = `${crop.height / side * 100}%`;
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.style.left = `${-crop.x / crop.width * 100}%`;
  img.style.top = `${-crop.y / crop.height * 100}%`;
  img.style.width = `${canvas.width / crop.width * 100}%`;
  img.style.height = `${canvas.height / crop.height * 100}%`;
  img.src = url;
  if (img.complete && img.naturalWidth) frame.replaceChildren(img);
  else img.addEventListener('load', () => frame.replaceChildren(img), { once: true });
  return frame;
}
