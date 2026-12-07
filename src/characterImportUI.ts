import { releaseCanvas } from './renderPerformance';
import {
  CHARACTER_ANCHORS, CHARACTER_IMAGE_SIZE, DEFAULT_CHARACTER_ANCHORS, prepareCharacterImage,
  type CharacterAnchor, type CharacterImage,
} from './characterImage';
import { onLocaleChange, t } from './i18n';

export function bindCharacterImport(
  saveCharacter: (name: string, image: CharacterImage, editingId?: string) => Promise<void>,
  getSelected: () => { id: string; name: string; image?: CharacterImage } | undefined,
): () => void {
  const input = document.querySelector<HTMLInputElement>('#character-image')!;
  const choose = document.querySelector<HTMLButtonElement>('#character-choose')!;
  const fileName = document.querySelector<HTMLElement>('#character-file-name')!;
  const name = document.querySelector<HTMLInputElement>('#character-name')!;
  const panel = document.querySelector<HTMLElement>('#character-calibration')!;
  const preview = document.querySelector<HTMLElement>('#character-preview')!;
  const select = document.querySelector<HTMLSelectElement>('#character-anchor')!;
  const status = document.querySelector<HTMLElement>('#character-import-status')!;
  const save = document.querySelector<HTMLButtonElement>('#character-save')!;
  let current: CharacterImage | null = null;
  let editingId: string | undefined;
  let revision = 0;
  const releasePreview = () => {
    releaseCanvas(preview.querySelector('canvas') ?? undefined);
    preview.replaceChildren();
  };

  const setLabel = (element: HTMLElement, key: string, vars?: Record<string, string>) => {
    const fullKey = `character_import.${key}`;
    if (vars) delete element.dataset.i18n;
    else element.dataset.i18n = fullKey;
    element.textContent = t(fullKey, vars);
  };
  const clearStatus = () => {
    delete status.dataset.i18n;
    status.textContent = '';
  };
  const syncFileName = (file?: File) => {
    if (!file) {
      fileName.removeAttribute('title');
      setLabel(fileName, 'empty');
      return;
    }
    delete fileName.dataset.i18n;
    fileName.textContent = fileName.title = file.name;
  };
  choose.addEventListener('click', () => input.click());
  onLocaleChange(() => {
    preview.querySelector('canvas')?.setAttribute('aria-label', t('character_import.preview'));
  });

  const dots = new Map(CHARACTER_ANCHORS.map((anchor, index) => {
    const option = new Option('', anchor);
    setLabel(option, anchor);
    select.add(option);
    const dot = document.createElement('span');
    dot.textContent = String(index + 1);
    dot.className = 'character-anchor';
    return [anchor, dot];
  }));

  const updateDots = () => {
    if (!current) return;
    for (const [anchor, dot] of dots) {
      const point = current.anchors[anchor];
      dot.style.left = `${point.x * 100}%`;
      dot.style.top = `${point.y * 100}%`;
      dot.classList.toggle('selected', select.value === anchor);
    }
  };
  const moveAnchor = (x: number, y: number) => {
    if (!current) return;
    current.anchors[select.value as CharacterAnchor] = {
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y)),
    };
    updateDots();
  };

  const showCalibration = (canvas: HTMLCanvasElement, initialName: string) => {
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', t('character_import.preview'));
    canvas.addEventListener('pointerdown', (event) => {
      const box = canvas.getBoundingClientRect();
      moveAnchor((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
    });
    canvas.addEventListener('keydown', (event) => {
      if (!current) return;
      const directions: Record<string, number[]> = {
        ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
      };
      const direction = directions[event.key];
      if (!direction) return;
      event.preventDefault();
      const point = current.anchors[select.value as CharacterAnchor];
      const step = event.shiftKey ? .02 : .004;
      moveAnchor(point.x + step * direction[0], point.y + step * direction[1]);
    });
    preview.append(canvas, ...dots.values());
    updateDots();
    panel.hidden = false;
    name.value = initialName;
    clearStatus();
  };

  document.getElementById('character-recalibrate')?.addEventListener('click', () => {
    const existing = getSelected();
    if (!existing?.image || save.disabled) return;
    const asset = existing.image;
    const currentRevision = ++revision;
    const details = document.querySelector<HTMLDetailsElement>('#character-import')!;
    details.open = true;
    const image = new Image();
    image.onload = () => {
      if (currentRevision !== revision) return;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = CHARACTER_IMAGE_SIZE;
      canvas.getContext('2d')!.drawImage(image, 0, 0);
      current = { ...asset, anchors: Object.fromEntries(
        CHARACTER_ANCHORS.map((anchor) => [anchor, { ...asset.anchors[anchor] }]),
      ) as CharacterImage['anchors'] };
      editingId = existing.id;
      input.value = '';
      syncFileName();
      releasePreview();
      showCalibration(canvas, existing.name);
      select.value = 'leftPaw';
      updateDots();
      setLabel(save, 'save');
      preview.scrollIntoView({ block: 'nearest' });
    };
    image.onerror = () => {
      if (currentRevision === revision) setLabel(status, 'open_error');
    };
    image.src = 'data:image/png;base64,' + asset.png;
  });

  select.addEventListener('change', updateDots);
  input.addEventListener('change', async () => {
    const currentRevision = ++revision;
    const file = input.files?.[0];
    syncFileName(file);
    current = null;
    editingId = undefined;
    setLabel(save, 'add');
    panel.hidden = true;
    releasePreview();
    clearStatus();
    if (!file) return;
    setLabel(status, 'processing');
    try {
      const { canvas, png } = await prepareCharacterImage(file);
      if (currentRevision !== revision) {
        releaseCanvas(canvas);
        return;
      }
      current = {
        version: 1, png,
        anchors: Object.fromEntries(
          CHARACTER_ANCHORS.map((anchor) => [anchor, { ...DEFAULT_CHARACTER_ANCHORS[anchor] }]),
        ) as CharacterImage['anchors'],
      };
      showCalibration(canvas, '');
    } catch (error) {
      if (currentRevision === revision) {
        clearStatus();
        status.textContent = error instanceof Error ? error.message : t('character_import.open_error');
      }
    }
  });

  save.addEventListener('click', async () => {
    if (!current || save.disabled) return;
    const cleanName = name.value.trim();
    if (!cleanName) {
      setLabel(status, 'need_name');
      name.focus();
      return;
    }
    input.disabled = choose.disabled = save.disabled = true;
    setLabel(status, 'saving');
    try {
      await saveCharacter(cleanName, current, editingId);
      current = null;
      input.value = '';
      syncFileName();
      panel.hidden = true;
      releasePreview();
      setLabel(status, editingId ? 'saved' : 'added', { name: cleanName });
      editingId = undefined;
    } catch (error) {
      console.error('Failed to save image character', error);
      setLabel(status, error instanceof Error && error.message === t('character_import.desktop') ? 'desktop' : 'save_error');
    } finally {
      input.disabled = choose.disabled = save.disabled = false;
    }
  });
  return () => {
    revision++;
    current = null;
    editingId = undefined;
    input.value = '';
    name.value = '';
    panel.hidden = true;
    releasePreview();
    syncFileName();
    clearStatus();
  };
}
