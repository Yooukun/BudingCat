export type AppThemeMode = 'system' | 'light' | 'dark';

export function normalizeAppThemeMode(value?: string | null): AppThemeMode {
  return value === 'light' || value === 'system' ? value : 'dark';
}

const themeTargets = new Map<HTMLElement, AppThemeMode>();
let systemTheme: MediaQueryList | undefined;

function applyTheme(target: HTMLElement, mode: AppThemeMode): void {
  const theme = mode === 'system' ? systemTheme?.matches ? 'dark' : 'light' : mode;
  if (target.dataset.theme !== theme) target.dataset.theme = theme;
  if (target === document.documentElement && target.style.colorScheme !== theme) target.style.colorScheme = theme;
}

export function setAppTheme(target: HTMLElement | null, value?: string | null): void {
  if (!target) return;
  if (!systemTheme) {
    systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => {
      for (const [element, mode] of themeTargets) applyTheme(element, mode);
    };
    if (typeof systemTheme.addEventListener === 'function') systemTheme.addEventListener('change', update);
    else systemTheme.addListener(update);
  }
  const mode = normalizeAppThemeMode(value);
  if (mode === 'system') themeTargets.set(target, mode);
  else themeTargets.delete(target);
  applyTheme(target, mode);
}

export type UiStyle = 'storybook' | 'native';

export function normalizeUiStyle(value?: string | null): UiStyle {
  return value === 'native' ? 'native' : 'storybook';
}
