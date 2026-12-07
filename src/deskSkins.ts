import builtins from './deskSkinBuiltins.json';
import type { KeyboardLayoutId } from './keyboardLayout';

export const DESK_DEVICES = ['keyboard', 'mouse', 'trackpad', 'tablet', 'gamepad', 'headphones'] as const;
export type DeskDevice = typeof DESK_DEVICES[number];
export type DeskSkinSlot = DeskDevice | 'macbook';
export type DeskSkins = Partial<Record<DeskSkinSlot, string>>;
export type PointerDevice = 'mouse' | 'trackpad' | 'tablet';

export interface DeskSkinManifest {
  schemaVersion: 1;
  device: DeskDevice;
  id: string;
  name: string;
  nameKey?: string;
  layouts?: readonly KeyboardLayoutId[];
  base?: string;
}
export interface ResolvedDeskSkins {
  keyboard: 'camp' | 'classic' | 'cream-pudding';
  mouse: 'pro-x2' | 'classic' | 'sakura-pink';
  trackpad: 'glass' | 'graphite';
  tablet: 'charcoal' | 'clay';
  gamepad: 'dualsense-edge' | 'classic' | 'xbe';
  headphones: 'silver' | 'classic';
}

const BUILTINS = builtins as DeskSkinManifest[];

export class DeskSkinRegistry {
  private external: DeskSkinManifest[] = [];

  setExternal(entries: readonly unknown[]): void {
    const accepted: DeskSkinManifest[] = [];
    for (const raw of entries) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as DeskSkinManifest;
      if (entry.schemaVersion !== 1 || typeof entry.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(entry.id) ||
          typeof entry.name !== 'string' || !entry.name.trim() || [...entry.name].length > 60 || /\p{Cc}/u.test(entry.name) ||
          BUILTINS.some(item => item.device === entry.device && item.id === entry.id) ||
          accepted.some(item => item.device === entry.device && item.id === entry.id)) continue;
      const base = BUILTINS.find(item => item.device === entry.device && item.id === entry.base);
      if (!base) continue;
      accepted.push({ schemaVersion: 1, device: entry.device, id: entry.id, name: entry.name.trim(),
        base: base.id, layouts: base.layouts });
    }
    this.external = accepted;
  }

  options(device: DeskDevice, layout: KeyboardLayoutId = '65'): DeskSkinManifest[] {
    return [...BUILTINS, ...this.external].filter(item => item.device === device && (!item.layouts || item.layouts.includes(layout)));
  }

  resolve(device: DeskDevice, id?: string, layout: KeyboardLayoutId = '65'): DeskSkinManifest {
    const choices = this.options(device, layout);
    return choices.find(choice => choice.id === id) ?? choices[0];
  }
}

export const deskSkinRegistry = new DeskSkinRegistry();

export const DEFAULT_DESK_SKINS: ResolvedDeskSkins = {
  keyboard: 'camp', mouse: 'pro-x2', trackpad: 'glass', tablet: 'charcoal', gamepad: 'xbe', headphones: 'silver',
};

export function normalizeDeskSkins(skins?: DeskSkins): ResolvedDeskSkins {
  const base = (device: DeskDevice) => {
    const skin = deskSkinRegistry.resolve(device, skins?.[device]);
    return skin.base ?? skin.id;
  };
  const keyboard = base('keyboard'), mouse = base('mouse'), gamepad = base('gamepad');
  return {
    keyboard: keyboard === 'classic' || keyboard === 'cream-pudding' ? keyboard : 'camp',
    mouse: mouse === 'classic' || mouse === 'sakura-pink' ? mouse : 'pro-x2',
    trackpad: base('trackpad') === 'graphite' ? 'graphite' : 'glass',
    tablet: base('tablet') === 'clay' ? 'clay' : 'charcoal',
    gamepad: gamepad === 'classic' || gamepad === 'dualsense-edge' ? gamepad : 'xbe',
    headphones: base('headphones') === 'classic' ? 'classic' : 'silver',
  };
}

export function macbookIsSilver(skins?: DeskSkins, legacyWhite = false): boolean {
  const skin = deskSkinRegistry.resolve('keyboard', skins?.macbook || (legacyWhite ? 'mac-silver' : 'mac-black'), 'macbook');
  return (skin.base ?? skin.id) === 'mac-silver';
}

export function selectedPointer(settings: { pointerDevice?: PointerDevice | ''; trackpadEnabled?: boolean; tabletMode?: string }): PointerDevice {
  return settings.pointerDevice || (settings.trackpadEnabled ? 'trackpad' : settings.tabletMode === 'tablet' ? 'tablet' : 'mouse');
}
