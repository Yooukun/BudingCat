import { ACTOR_SPACE } from '../budingSkin';
import { clamp, type PixelPoint } from './raster';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
const { width, height } = ACTOR_SPACE;

export interface Viewport { scale: number; offset: PixelPoint }
export const defaultViewport = (): Viewport => ({ scale: MIN_ZOOM, offset: { x: 0, y: 0 } });

export function viewportPoint(p: PixelPoint, rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>): PixelPoint {
  return { x: (p.x - rect.left) * width / rect.width, y: (p.y - rect.top) * height / rect.height };
}

export function worldPoint(view: Viewport, point: PixelPoint): PixelPoint {
  return { x: (point.x - view.offset.x) / view.scale, y: (point.y - view.offset.y) / view.scale };
}

export function zoomViewport(view: Viewport, requestedScale: number, pivot: PixelPoint, minimum = MIN_ZOOM): Viewport {
  const scale = clamp(Math.round(requestedScale * 10000) / 10000, minimum, MAX_ZOOM);
  if (scale === view.scale) return view;
  const at = worldPoint(view, pivot);
  return { scale, offset: { x: pivot.x - at.x * scale, y: pivot.y - at.y * scale } };
}

export function panViewport(view: Viewport, from: PixelPoint, to: PixelPoint): Viewport {
  return { ...view, offset: { x: view.offset.x + to.x - from.x, y: view.offset.y + to.y - from.y } };
}

export function onArtboard({ x, y }: PixelPoint): boolean {
  return x >= 0 && x < width && y >= 0 && y < height;
}

export function clampToArtboard({ x, y }: PixelPoint): PixelPoint {
  return { x: clamp(x, 0, width - 1), y: clamp(y, 0, height - 1) };
}

export function wheelNavigation(event: Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY' | 'ctrlKey' | 'metaKey'>, height: number) {
  const { deltaX, deltaY, deltaMode } = event;
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? height : 1;
  // Line-mode wheels and large discrete pixel steps are common on desktop mice.
  const discrete = !deltaX && (deltaMode !== 0 || Math.abs(deltaY) >= 80 && [40, 100, 120].some(step => deltaY % step === 0));
  return event.ctrlKey || event.metaKey || discrete
    ? { zoom: Math.exp(clamp(-deltaY * unit / 260, -1.2, 1.2)) }
    : { dx: -deltaX * unit, dy: -deltaY * unit };
}

export function workshopShortcut(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
  if (event.altKey) return;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
    if (key === 'y' && event.ctrlKey) return 'redo';
    if (key === '+' || key === '=') return 'zoom-in';
    if (key === '-') return 'zoom-out';
    if (key === '0') return 'zoom-reset';
    return;
  }
  if (event.code === 'Space') return 'hand-temporary';
  if (key === 'h') return 'hand-tool';
  if (key === '[') return 'brush-smaller';
  if (key === ']') return 'brush-larger';
}
