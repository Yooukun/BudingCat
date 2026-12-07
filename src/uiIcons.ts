export const AGENT_ICON_PATHS = {
  working: '<path d="M8.5 12.7c-1.5.8-3.6.6-3.5-.9.1-1.2 1.4-2.8 2.4-3.9 1-1.1 2.2-1.1 3.2 0 1 1.1 2.3 2.7 2.4 3.9.1 1.5-2 1.7-3.5.9-.4-.2-.6-.2-1 0z"/><ellipse cx="3.1" cy="6.8" rx="1.25" ry="1.75" transform="rotate(-24 3.1 6.8)"/><ellipse cx="6.4" cy="3.8" rx="1.2" ry="1.75"/><ellipse cx="10.6" cy="3.8" rx="1.2" ry="1.75"/><ellipse cx="14.1" cy="6.8" rx="1.25" ry="1.75" transform="rotate(24 14.1 6.8)"/>',
  thinking: '<circle cx="3" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="13" cy="8" r="1.2"/>',
  waiting: '<path d="M2.8 11.7h10.4c-1.5-1.3-2.1-2-2.1-4.5 0-1.9-1.2-3.4-3.1-3.4S4.9 5.3 4.9 7.2c0 2.5-.6 3.2-2.1 4.5ZM8 2v1.8m-1.5 9.9a1.7 1.7 0 0 0 3 0"/>',
  done: '<path d="m8 1.6 1.6 3.6 4 .5-2.9 2.7.8 3.9L8 10.4l-3.5 1.9.8-3.9-2.9-2.7 4-.5Z"/><path d="m10.1 13.5 1.6 1.4 3.2-3.3"/>',
  error: '<path d="M7.1 3.2a1 1 0 0 1 1.8 0l5.2 9a1 1 0 0 1-.9 1.5H2.8a1 1 0 0 1-.9-1.5Z"/><path d="M8 6v3.1m0 2v.1"/>',
  info: '<circle cx="8" cy="8" r="5.8"/><path d="M8 7.7v3.1m0-5.5v.1"/>',
  reward: '<path d="m4 14 9-9-3-3-9 9 1 2Z"/><path d="m10 2 1.5-1 2.5 2.5L13 5M4 8l3 3m-1 1 1.6 1.6 1.4-1.4"/>',
} as const;

export type BubbleTone = keyof typeof AGENT_ICON_PATHS;

const iconOffset: Record<BubbleTone, readonly [number, number]> = {
  working: [-.6, .3938], thinking: [0, 0], waiting: [0, -.3], done: [-.65, -.25],
  error: [0, -.1682], info: [0, 0], reward: [.5, .5],
};

export function agentIcon(tone: BubbleTone | 'idle'): string {
  const icon = tone === 'idle' ? 'info' : tone;
  const [x, y] = iconOffset[icon];
  return `<svg class="agent-state-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="translate(${x} ${y})">${AGENT_ICON_PATHS[icon]}</g></svg>`;
}

const EMOTION_DETAILS = {
  happy: '<path d="M6.5 12q1.5-2.5 3 0m5 0q1.5-2.5 3 0M10 15q2 4 4 0Z"/>',
  angry: '<path d="m6.5 10.5 3 1.6m8-1.6-3 1.6M10 17q2-3 4 0"/>',
  boop: '<circle cx="8" cy="11.6" r=".8"/><circle cx="16" cy="11.6" r=".8"/><circle cx="12" cy="14" r="1.55"/><path d="M12 15.5v1"/>',
  chin: '<path d="M7 10.5c1-1 2.7-.5 2.8.8.2-1.3 2-1.8 2.8-.8 1 1.3-1 3-2.8 4.3-1.9-1.3-3.8-3-2.8-4.3Zm7 .9q1.3-2.3 2.7 0M11 16q1 2 2 0"/>',
  dizzy: '<path d="m6.7 10 2.6 2.6m0-2.6-2.6 2.6m8-2.6 2.6 2.6m0-2.6-2.6 2.6"/><ellipse cx="12" cy="16.2" rx="1.5" ry="1.15"/>',
  sleep: '<path d="M6.5 11.5q1.6 2 3.1 0m4.8 0q1.6 2 3.1 0m-6.5 4.7q1-.9 2 0"/>',
} as const;

export function emotionIcon(name: string): string {
  const details = EMOTION_DETAILS[name as keyof typeof EMOTION_DETAILS];
  if (!details) return '';
  return `<svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.2 9.2-.4-5.6 5 2.9a11.7 11.7 0 0 1 6.4 0l5-2.9-.4 5.6a6.5 6.5 0 0 1 1 3.4c0 4.2-3.9 7-8.8 7s-8.8-2.8-8.8-7a6.5 6.5 0 0 1 1-3.4Z"/>${details}</svg>`;
}
