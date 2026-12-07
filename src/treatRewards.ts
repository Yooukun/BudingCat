import type { TreatFlavor } from './treatTypes';

export const TREAT_GOAL = 500;
export const REWARD_FLAVORS = ['chicken', 'tuna', 'salmon', 'bonito', 'lobster'] as const;

export interface TreatRewardSettings {
  typingCharProgress?: number;
  typingCharTotal?: number;
  treatInventory?: Partial<Record<TreatFlavor, number>>;
  treatFedTotal?: number;
  treatFedCount?: number;
  treatToastEnabled?: boolean;
}

export function acceptTreatProgress<T extends TreatRewardSettings>(current: T, next: TreatRewardSettings): T {
  if (next.typingCharTotal === undefined || next.typingCharTotal < (current.typingCharTotal ?? 0) ||
      (next.treatFedTotal ?? 0) < (current.treatFedTotal ?? 0)) return current;
  return { ...current, ...next };
}

function count(value?: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

export function treatMenuState(settings: TreatRewardSettings, selected?: TreatFlavor) {
  const progress = count(settings.typingCharProgress) % TREAT_GOAL;
  const inventory = Object.fromEntries(REWARD_FLAVORS.map(flavor =>
    [flavor, count(settings.treatInventory?.[flavor] ?? (!settings.treatInventory && flavor === 'chicken' ? 1 : 0))],
  )) as Record<TreatFlavor, number>;
  const fed = Math.max(count(settings.treatFedTotal), count(settings.treatFedCount));
  const total = REWARD_FLAVORS.reduce((sum, flavor) => sum + inventory[flavor], 0);
  return { progress, left: TREAT_GOAL - progress, inventory, fed, canFeed: selected ? inventory[selected] > 0 : total > 0 };
}
