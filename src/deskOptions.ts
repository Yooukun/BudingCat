import { selectedPointer, type PointerDevice } from './deskSkins';

interface DeskOptions {
  keyboardLayout: string;
  whiteKeyboard?: boolean;
  trackpadEnabled?: boolean;
  pointerDevice?: PointerDevice | '';
  tabletMode?: string;
}

export function syncDeskOptions(settings: DeskOptions, showPointerOptions: boolean, trackpadUnavailable: boolean): void {
  const white = settings.whiteKeyboard === true;
  const trackpad = settings.trackpadEnabled === true;
  document.querySelectorAll('[data-mac-finish]').forEach((el) => {
    el.classList.toggle('hidden', settings.keyboardLayout !== 'macbook');
  });
  document.querySelectorAll('[data-pad-options]').forEach((el) => {
    el.classList.toggle('hidden', !showPointerOptions);
  });
  document.querySelectorAll('[data-pad-error]').forEach((el) => {
    el.classList.toggle('hidden', !showPointerOptions || !trackpad || !trackpadUnavailable);
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-finish], [data-pointer]')) {
    const active =
      button.dataset.finish !== undefined
        ? button.dataset.finish === (white ? 'white' : 'black')
        : button.dataset.pointer === selectedPointer(settings);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}
