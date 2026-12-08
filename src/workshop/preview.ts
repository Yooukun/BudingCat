import type { BudingManifest } from '../budingSkin';
import { BudingRigRenderer } from '../budingRigRenderer';
import { catAudio } from '../audio';
import { BudingCatEngine } from '../catEngine';
import { DEFAULT_BUILTIN_CATS, type CatSkinConfig } from '../catSkins';
import type { SkinArchive } from './archive';
import { asSkinData } from './document';

export const POSES = {
  idle: '待机', typing: '65键双手', mouse: '108键鼠标', trackpad: '触控板', tablet: '数位板',
  gamepad: '平放手柄', headset: '戴耳机', tail: '尾巴拍键', handover: '猫咪换班',
} as const;

export const EXPRESSIONS = {
  blink: '眨眼', happy: '开心', angry: '生气', chin: '爱心', boop: '戳鼻', dizzy: '晃晕',
  sleep: '瞌睡', scruff: '拎后颈',
} as const;
export type Pose = keyof typeof POSES | keyof typeof EXPRESSIONS;

export class WorkshopPreview {
  private readonly engine: BudingCatEngine;
  private readonly observer: ResizeObserver;
  private current: CatSkinConfig | undefined;
  private active: Pose = 'idle';
  private timers = new Set<number>();
  private revision = 0;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    // The workshop has its own webview, so muted demos never change desktop audio settings.
    catAudio.setEnabled(false);
    catAudio.setTypingSoundEnabled(false);
    this.engine = new BudingCatEngine(canvas, { embedded: true, allowDeepSleepFreeze: false });
    this.engine.showKeyBubbles = false;
    this.observer = new ResizeObserver(() => this.engine.resize());
    this.observer.observe(canvas);
    this.engine.start();
    void this.engine.setCatAppearance('buding', DEFAULT_BUILTIN_CATS[0], false);
  }

  async update(archive: SkinArchive) {
    if (this.disposed) return;
    this.current = { ...DEFAULT_BUILTIN_CATS[0], id: archive.manifest.id, name: archive.manifest.name,
      builtin: false, skinPack: asSkinData(archive) };
    await this.engine.setCatAppearance(this.current.id, this.current, false);
    if (!this.disposed && this.active !== 'handover') await this.play(this.active);
  }

  adjustTail(id: string, tail: BudingManifest['tail']) {
    if (!this.disposed) this.engine.setPreviewTailRig(id, tail);
  }

  blink() { if (!this.disposed) this.engine.triggerBlinkDemo(); }

  private later(ms: number, handler: () => void) {
    const timer = window.setTimeout(() => { this.timers.delete(timer); handler(); }, ms);
    this.timers.add(timer);
  }

  private reset() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    const pet = this.engine;
    pet.finishHandover();
    pet.onKeyUp(0x41); pet.onKeyUp(0x4c); pet.onKeyUp(0x0d); pet.onKeyUp(0x27);
    pet.setTailKeyConfig('off', []);
    pet.onTrackpad([]);
    pet.onMouseUp('left');
    pet.setTabletActive(false);
    pet.setTrackpad(false);
    pet.setGamepadActive(false);
    pet.setHeadphones(false);
    pet.setKeyboardConfig('65', 'viewer', true);
    pet.triggerWakeDemo();
  }

  async play(pose: Pose) {
    const revision = ++this.revision;
    this.active = pose;
    this.reset();
    const pet = this.engine;
    if (pose === 'handover') {
      const guest = this.current;
      if (!guest) return;
      const resident = guest.id === 'buding' ? DEFAULT_BUILTIN_CATS[1] : DEFAULT_BUILTIN_CATS[0];
      await pet.setCatAppearance(resident.id, resident, false);
      if (revision !== this.revision) return;
      this.later(180, () => void pet.setCatAppearance(guest.id, guest));
      return;
    }
    if (this.current) await pet.setCatAppearance(this.current.id, this.current, false);
    if (revision !== this.revision) return;
    switch (pose) {
      case 'typing': {
        const type = () => {
          pet.onKeyDown(0x41, false); pet.onKeyDown(0x4c, false);
          this.later(360, () => { pet.onKeyUp(0x41); pet.onKeyUp(0x4c); });
          this.later(760, type);
        };
        type();
        break;
      }
      case 'mouse': pet.setKeyboardConfig('108', 'viewer', true); pet.onMouseDown('left'); break;
      case 'trackpad': pet.setKeyboardConfig('108', 'viewer', true); pet.setTrackpad(true);
        pet.onTrackpad([{ id: 1, x: .25, y: .58 }]); break;
      case 'tablet': pet.setKeyboardConfig('108', 'viewer', true); pet.setTabletActive(true);
        pet.onMouseDown('left', { id: 1, x: .47, y: .58 }); break;
      case 'gamepad': pet.setGamepadActive(true);
        pet.onGamepadState({ active: true, lx: .66, ly: .18, rx: -.47, ry: .33, lt: 0, rt: 0, buttons: 0x1000 }); break;
      case 'tail': {
        pet.setKeyboardConfig('108', 'cat', true);
        pet.setTailKeyConfig('custom', ['enter', 'right']);
        const tap = (vk: number) => {
          pet.onKeyDown(vk, false);
          this.later(140, () => pet.onKeyUp(vk));
          this.later(920, () => tap(vk === 0x0d ? 0x27 : 0x0d));
        };
        tap(0x0d);
        break;
      }
      case 'headset': pet.setHeadphones(true); break;
      case 'blink': pet.triggerBlinkDemo(); break;
      case 'happy': pet.triggerHappyDemo(); break;
      case 'angry': pet.triggerCrossDemo(); break;
      case 'chin': pet.triggerChinScratchDemo(); break;
      case 'boop': pet.triggerBoopDemo(); break;
      case 'dizzy': pet.triggerDizzyDemo(); break;
      case 'sleep': pet.triggerSleepDemo(); break;
      case 'scruff': pet.triggerScruffDemo(); break;
      case 'idle': break;
    }
  }

  dispose() {
    this.disposed = true;
    this.current = undefined;
    this.revision++;
    this.reset();
    this.observer.disconnect();
    this.engine.dispose();
    BudingRigRenderer.releaseShared();
  }
}
