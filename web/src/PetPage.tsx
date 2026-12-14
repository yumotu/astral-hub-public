/** @deprecated 桌宠入口在 0.12.1 暂停。保留页面、悬浮实现及桌宠避让测试，供恢复入口时使用。 */
import './PetPage.css';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  ArrowRight,
  ChevronLeft,
  Heart,
  LoaderCircle,
  MessageCircle,
  Moon,
  PawPrint,
  Pin,
  RefreshCw,
  Send,
  Sparkles,
  Utensils,
  Zap,
} from 'lucide-react';
import { runAIPlugin } from './ai';
import { scopedStorageKey } from './data';
import type { Plugin, Settings } from './types';
import {
  applyPetAction,
  buildPetPrompt,
  DEFAULT_PET,
  normalizePet,
  petMood,
  PET_SPRITE,
} from '../../shared/pet.mjs';

type PetState = {
  name: string;
  mood: number;
  energy: number;
  bond: number;
  fed: number;
  lastAction: string;
  updatedAt: string;
};
type PetMessage = { id: string; role: 'pet' | 'user'; text: string; at: string };
type PetAction = 'pet' | 'feed' | 'play' | 'rest';
const ACTION_ANIMATIONS: Record<PetAction, WhaleAnimation> = {
  pet: 'waving',
  feed: 'jumping',
  play: 'running',
  rest: 'waiting',
};

const PET_PLUGIN: Plugin = {
  id: 'smart-desktop-pet',
  name: '大肥鱼',
  version: '1.0.0',
  description: '来自鱼社的蓝色鲸鱼娘大肥鱼，保留摸摸、喂食、玩耍、休息和聊天。',
  icon: 'sparkles',
  prompt: '',
  inputLabel: '和大肥鱼说点什么',
  inputPlaceholder: '今天过得怎么样？',
  capabilities: ['ai.text'],
};

type WhaleAnimation = keyof typeof PET_SPRITE.tracks;

export function WhaleSprite({ animation }: { animation: WhaleAnimation }) {
  const spriteRef = useRef<HTMLDivElement | null>(null);
  const [imageReady, setImageReady] = useState(false);
  const frameRef = useRef({ animation: '' as WhaleAnimation | '', index: 0, elapsed: 0 });
  const track = PET_SPRITE.tracks[animation];

  useEffect(() => {
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (!cancelled) setImageReady(true);
    };
    image.src = PET_SPRITE.atlasUrl;
    return () => {
      cancelled = true;
      image.onload = null;
    };
  }, []);

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let last = 0;
    let running = false;
    frameRef.current = { animation, index: 0, elapsed: 0 };

    const paint = (index: number) => {
      const node = spriteRef.current;
      if (!node) return;
      node.style.backgroundPosition =
        `${-index * PET_SPRITE.cell.width}px ${-track.row * PET_SPRITE.cell.height}px`;
    };

    const tick = (now: number) => {
      const state = frameRef.current;
      state.elapsed += now - last;
      last = now;
      while (
        state.index < track.frames - 1 &&
        state.elapsed >= track.durations[state.index]
      ) {
        state.elapsed -= track.durations[state.index];
        state.index += 1;
      }
      if (state.index === track.frames - 1 && state.elapsed >= track.durations[state.index]) {
        state.elapsed = 0;
        state.index = 0;
      }
      paint(state.index);
      frame = requestAnimationFrame(tick);
    };

    // Reduced motion and hidden tabs hold the current frame instead of scheduling
    // new ones; `last` is reset on resume so the pause never counts as elapsed time.
    const stop = () => {
      if (!running) return;
      running = false;
      cancelAnimationFrame(frame);
    };
    const start = () => {
      if (running || motion.matches || document.hidden) return;
      running = true;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      if (motion.matches || document.hidden) stop();
      else start();
    };

    paint(0);
    sync();
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      stop();
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [animation, track]);

  return (
    <div
      ref={spriteRef}
      className={`pet-whale-sprite ${imageReady ? 'is-ready' : ''}`}
      style={{
        backgroundImage: imageReady ? `url(${PET_SPRITE.atlasUrl})` : undefined,
        backgroundSize: `${PET_SPRITE.cell.width * PET_SPRITE.columns}px ${PET_SPRITE.cell.height * PET_SPRITE.rows.length}px`,
      }}
      role="img"
      aria-label="大肥鱼鲸鱼娘桌宠"
    />
  );
}

type PetOverlayPosition = { right: number; bottom: number };
/**
 * Stored as `{ right, bottom, docked, phoneDocked }`. Entries saved before phones docked by
 * default have no `phoneDocked`, and then read as docked.
 */
type PetOverlayPlacement = PetOverlayPosition & {
  /** Wide screens: the whale floats until the user docks it. */
  docked: boolean;
  /** Phones: the whale stays docked at the right edge until the user pulls it out. */
  phoneDocked: boolean;
};
type PetDrag = {
  /** Element that received the pointer down and holds the capture. */
  holder: 'sprite' | 'grip';
  pointerId: number;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
  moved: boolean;
  /** Overlay rect captured when the drag starts, dock offset included. */
  rect: DOMRect | null;
  /**
   * Offset that keeps the sprite where it was once a docked overlay drops its dock transform.
   * Measured in the commit that turns on dragging; null until then.
   */
  offset: { x: number; y: number } | null;
};

const DEFAULT_OVERLAY_POSITION: PetOverlayPosition = { right: 24, bottom: 20 };
/** Phones keep the whale closer to the corner, above the bottom navigation. */
const DEFAULT_PHONE_POSITION: PetOverlayPosition = { right: 12, bottom: 12 };
/** Releasing the whale this close to the right viewport edge docks it there. */
const DOCK_EDGE_DISTANCE = 48;
/** Pages that own a phone composer; the overlay stays off them on phones. */
const CONVERSATION_PAGES = new Set(['pi', 'superagent', 'focus-radar']);
const COMPACT_LAYOUT = '(max-width: 768px)';
/** Page controls the floating whale must not keep clickable, by position, from the user. */
const CONTROL_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="tab"]',
  '[role="link"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[role="option"]',
].join(',');
/**
 * Layers that take over the page. Every backdrop in the app contains a dialog role;
 * `.file-workbench` has none, and the drawers are flagged by the class they toggle when open.
 */
const OPEN_LAYER_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  'dialog[open]',
  '.file-workbench',
  '.nav-scrim.is-open',
  '.project-navigation-scrim.is-open',
  '.sidebar.open',
  '.shell[data-mobile-panel]',
].join(',');
const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function loadOverlayPlacement(key: string, compact: boolean): PetOverlayPlacement {
  const fallback = compact ? DEFAULT_PHONE_POSITION : DEFAULT_OVERLAY_POSITION;
  try {
    const value = JSON.parse(localStorage.getItem(key) || '{}');
    const right =
      typeof value.right === 'number' && Number.isFinite(value.right)
        ? Math.max(8, Math.round(value.right))
        : fallback.right;
    const bottom =
      typeof value.bottom === 'number' && Number.isFinite(value.bottom)
        ? Math.max(8, Math.round(value.bottom))
        : fallback.bottom;
    return {
      right,
      bottom,
      docked: value.docked === true,
      phoneDocked: value.phoneDocked !== false,
    };
  } catch {
    return { ...fallback, docked: false, phoneDocked: true };
  }
}

/**
 * Whether the sprite covers a page control. A floating whale steps aside for any control it
 * touches. The docked tab lives in the page margin and only brushes the edge of full-width list
 * rows, so it steps aside only for a control that it covers by more than a quarter.
 */
function spriteCoversControl(sprite: HTMLElement, substantialOnly: boolean) {
  const rect = sprite.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const covered = new Set<Element>();
  // 30% to 70% stays inside the sprite's clipped frame on both the wide and the phone size.
  for (const fx of [0.3, 0.5, 0.7]) {
    for (const fy of [0.3, 0.5, 0.7]) {
      const x = rect.left + rect.width * fx;
      const y = rect.top + rect.height * fy;
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
      for (const node of document.elementsFromPoint(x, y)) {
        if (node.closest('.pet-overlay')) continue;
        const control = node.closest(CONTROL_SELECTOR);
        if (control) covered.add(control);
      }
    }
  }
  if (!substantialOnly) return covered.size > 0;
  for (const control of covered) {
    const area = control.getBoundingClientRect();
    const width = Math.min(area.right, rect.right) - Math.max(area.left, rect.left);
    const height = Math.min(area.bottom, rect.bottom) - Math.max(area.top, rect.top);
    if (width > 0 && height > 0 && (width * height) / (area.width * area.height) > 0.25) return true;
  }
  return false;
}

/** Closed layers can stay mounted behind `hidden` or `display: none`; only rendered ones count. */
function isRendered(element: Element) {
  return !element.closest('[hidden],[inert]') && element.getClientRects().length > 0;
}

function isTextEntry(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type);
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(query).matches,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const sync = () => setMatches(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);

  return matches;
}

type PetOverlayProps = {
  scope: string;
  page: string;
  onOpen: () => void;
};

/** Floating whale companion shared by the non-pet pages. It is switched off on phones. */
export function PetOverlay(props: PetOverlayProps) {
  const compactLayout = useMediaQuery(COMPACT_LAYOUT);
  // 手机端暂不显示桌宠。停靠与拖动的实现保留在 WidePetOverlay 和 pet.css 里，重新打开时去掉这一行。
  if (compactLayout) return null;
  return <WidePetOverlay {...props} />;
}

function WidePetOverlay({ scope, page, onOpen }: PetOverlayProps) {
  const compactLayout = useMediaQuery(COMPACT_LAYOUT);
  const conversationPage = CONVERSATION_PAGES.has(page);
  const positionKey = useMemo(() => scopedStorageKey('pet-overlay', scope), [scope]);
  const [placement, setPlacement] = useState<PetOverlayPlacement>(() =>
    loadOverlayPlacement(positionKey, compactLayout),
  );
  const [dragging, setDragging] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [yielding, setYielding] = useState(false);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const spriteRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<PetDrag | null>(null);
  const skipClickRef = useRef(false);
  const syncYieldRef = useRef<() => void>(() => {});
  // Each layout remembers its own choice: phones dock by default, wide screens float.
  const docked = compactLayout ? placement.phoneDocked : placement.docked;

  useEffect(() => {
    setPlacement(loadOverlayPlacement(positionKey, compactLayout));
  }, [positionKey]);

  useEffect(() => {
    try {
      localStorage.setItem(positionKey, JSON.stringify(placement));
    } catch {
      // A failed position save must not affect navigation or the pet page.
    }
  }, [placement, positionKey]);

  // `data-pet` on <html> sizes the right-hand strip that keeps the whale off page content.
  useEffect(() => {
    document.documentElement.dataset.pet =
      compactLayout && conversationPage ? 'hidden' : docked ? 'docked' : 'floating';
  }, [compactLayout, conversationPage, docked]);

  useEffect(
    () => () => {
      delete document.documentElement.dataset.pet;
    },
    [],
  );

  useEffect(() => {
    const root = document.documentElement;
    let modalFlagOwned = false;
    let focusedEntry: HTMLElement | null = null;

    const syncLayers = () => {
      let open = false;
      for (const layer of document.querySelectorAll(OPEN_LAYER_SELECTOR)) {
        if (isRendered(layer)) {
          open = true;
          break;
        }
      }
      if (open) {
        root.dataset.modalOpen = 'true';
        modalFlagOwned = true;
      } else if (modalFlagOwned) {
        // Only drop a flag this overlay raised, so other features may share it.
        delete root.dataset.modalOpen;
        modalFlagOwned = false;
      }
      // A focused field removed from the document never fires focusout.
      if (focusedEntry && !focusedEntry.isConnected) {
        focusedEntry = null;
        delete root.dataset.composerFocus;
      }
    };
    const syncFocus = () => {
      const active = document.activeElement;
      focusedEntry =
        isTextEntry(active) && !overlayRef.current?.contains(active) ? active : null;
      if (focusedEntry) root.dataset.composerFocus = 'true';
      else delete root.dataset.composerFocus;
    };
    // Focus moving on to another field re-raises the flag through `focusin` in the same task.
    const onFocusOut = () => {
      focusedEntry = null;
      delete root.dataset.composerFocus;
    };

    syncLayers();
    syncFocus();
    // Coalesce bursts of mutations into one selector pass per frame.
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        syncLayers();
        syncYieldRef.current();
      });
    };
    const observer = new MutationObserver((records) => {
      const overlay = overlayRef.current;
      if (overlay && records.every((record) => overlay.contains(record.target))) return;
      schedule();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'role', 'open', 'data-mobile-panel', 'inert'],
    });
    document.addEventListener('focusin', syncFocus);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('focus', syncFocus);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('focusin', syncFocus);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('focus', syncFocus);
      if (modalFlagOwned) delete root.dataset.modalOpen;
      delete root.dataset.composerFocus;
    };
  }, []);

  // A smaller window must not leave the whale above or beside the viewport.
  useEffect(() => {
    const keepOnScreen = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      setPlacement((current) => {
        const right = Math.min(current.right, Math.max(8, width - 48));
        const bottom = Math.min(current.bottom, Math.max(8, height - 48));
        return right === current.right && bottom === current.bottom
          ? current
          : { ...current, right, bottom };
      });
    };
    window.addEventListener('resize', keepOnScreen);
    return () => window.removeEventListener('resize', keepOnScreen);
  }, []);

  // The overlay's dock transform and the sprite's drag transform are written at different
  // times: classes change on commit, the pointer delta on every move. Re-balance both inside
  // the commit that toggles `dragging` so no frame shows both offsets or neither.
  useLayoutEffect(() => {
    const sprite = spriteRef.current;
    const drag = dragRef.current;
    if (!sprite) return;
    if (dragging && drag?.rect) {
      // A docked overlay has just dropped its dock transform: measure where it floats now so the
      // sprite stays where the pointer picked it up.
      const floating = overlayRef.current?.getBoundingClientRect();
      drag.offset ??= floating
        ? { x: drag.rect.right - floating.right, y: drag.rect.bottom - floating.bottom }
        : { x: 0, y: 0 };
      sprite.style.transform = `translate3d(${drag.offset.x + drag.dx}px, ${drag.offset.y + drag.dy}px, 0)`;
    } else if (!dragging) {
      sprite.style.transform = '';
    }
  }, [dragging, placement]);

  // A whale that covers a page control fades out and lets the click through. A floating whale does
  // so for any control it touches; the docked tab only when it covers most of one.
  // It is checked after page, placement and layout changes, on scroll and resize, and when
  // page content changes (through the mutation observer above); only while the whale shows.
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const sprite = spriteRef.current;
      const root = document.documentElement;
      const active =
        sprite &&
        !dragging &&
        root.dataset.modalOpen !== 'true' &&
        root.dataset.keyboard !== 'open' &&
        isRendered(overlay);
      setYielding(active ? spriteCoversControl(sprite, docked) : false);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    syncYieldRef.current = schedule;
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      syncYieldRef.current = () => {};
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [docked, dragging, page, placement, compactLayout]);

  const pageLabel =
    ({
      superagent: '智能管家',
      workspace: '工作台',
      mail: '邮件',
      investment: '投资研究',
      learning: '学习',
      yushe: '鱼社管家',
      pi: '对话',
    } as Record<string, string>)[page] || '星屿';
  const animation: WhaleAnimation =
    page === 'superagent' || page === 'yushe' ? 'running' : page === 'investment' ? 'review' : page === 'mail' ? 'waiting' : 'idle';
  // Phones show the sprite neither on conversation pages nor as the docked pull tab; pulling the
  // tab out shows it at once so that it can follow the pointer.
  const spriteHidden = compactLayout && (conversationPage || (docked && !dragging));
  // The grip that starts a drag stays mounted, because it holds the pointer capture.
  const gripHeld = dragging && dragRef.current?.holder === 'grip';

  function setDocked(value: boolean) {
    setPlacement((current) => ({ ...current, [compactLayout ? 'phoneDocked' : 'docked']: value }));
  }

  function activate() {
    if (!docked) onOpen();
    else setDocked(false);
  }

  function onPointerDown(event: React.PointerEvent<HTMLElement>) {
    if (event.button > 0) return;
    // Keep page focus and selection untouched; the whale follows the pointer through a transform.
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      holder: event.currentTarget === spriteRef.current ? 'sprite' : 'grip',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      dy: 0,
      moved: false,
      rect: null,
      offset: null,
    };
  }

  function onPointerMove(event: React.PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.dx = event.clientX - drag.startX;
    drag.dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(drag.dx, drag.dy) < 4) return;
      drag.moved = true;
      drag.rect = overlayRef.current?.getBoundingClientRect() ?? null;
      drag.offset = null;
      setDragging(true);
    }
    // The sprite carries the pointer delta. The dock offset is added in the commit that turns on
    // dragging, so until then it moves by the pointer delta alone.
    const sprite = spriteRef.current;
    if (sprite) {
      sprite.style.transform = `translate3d(${(drag.offset?.x ?? 0) + drag.dx}px, ${(drag.offset?.y ?? 0) + drag.dy}px, 0)`;
    }
  }

  function onPointerUp(event: React.PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    if (!drag.moved) return;
    // The click that follows a drag release must not open the pet page, dock or recall the whale.
    skipClickRef.current = true;
    window.setTimeout(() => {
      skipClickRef.current = false;
    }, 0);
    if (event.type === 'pointercancel' || !drag.rect) {
      setDragging(false);
      return;
    }
    // On phones the placement counts from the bottom navigation, which the whale floats above.
    const baseline = compactLayout ? drag.rect.bottom + placement.bottom : window.innerHeight;
    const right = Math.round(window.innerWidth - (drag.rect.right + drag.dx));
    const bottom = clamp(
      Math.round(baseline - (drag.rect.bottom + drag.dy)),
      8,
      Math.max(8, baseline - 48),
    );
    const dock = right <= DOCK_EDGE_DISTANCE;
    setPlacement((current) => ({
      ...current,
      right: dock ? Math.max(8, right) : clamp(right, 8, window.innerWidth - 48),
      bottom,
      [compactLayout ? 'phoneDocked' : 'docked']: dock,
    }));
    setDragging(false);
  }

  return (
    <div
      ref={overlayRef}
      className={`pet-overlay${conversationPage ? ' in-conversation' : ''}${docked && !dragging ? ' is-docked' : ''}${dragging ? ' is-dragging' : ''}${revealed ? ' is-hovered' : ''}`}
      data-yielding={yielding ? 'true' : undefined}
      style={
        {
          right: placement.right,
          // On phones the whale floats above the bottom navigation; the space it keeps follows the bar.
          bottom: compactLayout
            ? `calc(var(--bottom-nav-space, 0px) + ${placement.bottom}px)`
            : placement.bottom,
          '--pet-anchor-right': `${placement.right}px`,
        } as CSSProperties
      }
      onPointerEnter={() => setRevealed(true)}
      onPointerLeave={() => setRevealed(false)}
    >
      <div
        ref={spriteRef}
        className="pet-overlay-sprite"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onClick={() => {
          if (skipClickRef.current) {
            skipClickRef.current = false;
            return;
          }
          activate();
        }}
        onFocus={() => setRevealed(true)}
        onBlur={() => setRevealed(false)}
        role="button"
        tabIndex={0}
        aria-label={docked ? '召回大肥鱼桌宠' : '打开大肥鱼桌宠'}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          activate();
        }}
      >
        <span className="pet-overlay-shadow" aria-hidden="true" />
        {!spriteHidden && <WhaleSprite animation={animation} />}
        <span className="pet-dock-handle" aria-hidden="true">
          <span className="pet-handle-chevron">
            <ChevronLeft size={14} />
          </span>
          <span className="pet-handle-paw">
            <PawPrint size={14} />
          </span>
        </span>
      </div>
      {((yielding && !docked) || gripHeld) && (
        <button
          type="button"
          className="pet-grip"
          aria-label="停靠大肥鱼桌宠"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onClick={() => {
            if (skipClickRef.current) {
              skipClickRef.current = false;
              return;
            }
            setDocked(true);
          }}
        >
          <Pin size={15} aria-hidden="true" />
        </button>
      )}
      <div className="pet-overlay-panel" role="status" aria-hidden={!revealed}>
        <strong>大肥鱼</strong>
        <span>{pageLabel} · 在线</span>
        <small>拖动调整位置，靠近右缘停靠，点击打开桌宠</small>
      </div>
    </div>
  );
}

function newId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
}

function loadPet(key: string): { pet: PetState; messages: PetMessage[] } {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}');
    const pet = normalizePet(raw.pet);
    if (pet.name === '小屿') pet.name = DEFAULT_PET.name;
    const messages = Array.isArray(raw.messages)
      ? raw.messages
          .filter(
            (m: unknown): m is PetMessage =>
              !!m &&
              typeof m === 'object' &&
              typeof (m as PetMessage).text === 'string' &&
              ((m as PetMessage).role === 'pet' || (m as PetMessage).role === 'user') &&
              typeof (m as PetMessage).id === 'string',
          )
          .slice(-40)
      : [];
    return { pet, messages };
  } catch {
    return { pet: normalizePet(DEFAULT_PET), messages: [] };
  }
}

function initialMessages(): PetMessage[] {
  return [
    {
      id: newId(),
      role: 'pet',
      text: '嗨，我是大肥鱼。今天也在这里陪你。',
      at: new Date().toISOString(),
    },
  ];
}

export function PetPage({
  settings,
  aiConfigured,
  scope,
  openSettings,
}: {
  settings: Settings;
  aiConfigured: boolean;
  scope: string;
  openSettings: () => void;
}) {
  const storageKey = useMemo(() => scopedStorageKey('pet', scope), [scope]);
  const loaded = useMemo(() => loadPet(storageKey), [storageKey]);
  const [pet, setPet] = useState<PetState>(() =>
    normalizePet(loaded.messages.length ? loaded.pet : DEFAULT_PET),
  );
  const [messages, setMessages] = useState<PetMessage[]>(() =>
    loaded.messages.length ? loaded.messages : initialMessages(),
  );
  const [speech, setSpeech] = useState('今天也在这里。');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [animation, setAnimation] = useState<WhaleAnimation>('idle');
  const [resetting, setResetting] = useState(false);
  const animationTimer = useRef<number | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const mood = petMood(pet);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ pet, messages }));
    } catch {
      // 桌宠状态是本地陪伴数据，存储失败不应阻断当前页面。
    }
  }, [messages, pet, storageKey]);

  useEffect(() => {
    const node = chatRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, busy]);

  function addMessage(role: PetMessage['role'], text: string) {
    setMessages((current) => [
      ...current.slice(-39),
      { id: newId(), role, text, at: new Date().toISOString() },
    ]);
  }

  function bump(message: string) {
    setSpeech(message);
  }

  function animate(next: WhaleAnimation, duration = 1800) {
    if (animationTimer.current !== null) window.clearTimeout(animationTimer.current);
    setAnimation(next);
    animationTimer.current = window.setTimeout(() => {
      animationTimer.current = null;
      setAnimation('idle');
    }, duration);
  }

  function interact(action: PetAction) {
    const result = applyPetAction(pet, action);
    setPet(result.pet);
    bump(result.message);
    animate(ACTION_ANIMATIONS[action]);
    addMessage('pet', result.message);
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    if (!aiConfigured) {
      setError('桌宠聊天需要连接个人服务器，或在设置里配置本机 DeepSeek Key。');
      return;
    }
    setError('');
    setInput('');
    addMessage('user', text);
    setBusy(true);
    animate('running', 240000);
    try {
      const recent = messages
        .slice(-6)
        .map((m) => `${m.role === 'pet' ? pet.name : '我'}：${m.text}`);
      const reply = await runAIPlugin(
        settings,
        { ...PET_PLUGIN, prompt: buildPetPrompt(pet, recent) },
        text,
      );
      addMessage('pet', reply.trim());
      bump('我在听。');
      setPet((current) => ({
        ...normalizePet(current),
        mood: Math.min(100, current.mood + 2),
        bond: Math.min(100, current.bond + 1),
        updatedAt: new Date().toISOString(),
      }));
    } catch (e) {
      setError((e as Error).message);
      bump('唔，我刚刚走神了。');
      animate('failed');
    } finally {
      setBusy(false);
      if (animationTimer.current !== null) window.clearTimeout(animationTimer.current);
      animationTimer.current = null;
      setAnimation('idle');
    }
  }

  function reset() {
    if (!resetting) {
      setResetting(true);
      return;
    }
    setPet(normalizePet(DEFAULT_PET));
    setMessages(initialMessages());
    setSpeech('我们重新认识一下吧。');
    animate('waving');
    setResetting(false);
    setError('');
  }

  const bars = [
    { label: '心情', value: pet.mood, icon: Heart, tone: 'mood' },
    { label: '精力', value: pet.energy, icon: Zap, tone: 'energy' },
    { label: '亲密度', value: pet.bond, icon: PawPrint, tone: 'bond' },
  ];

  return (
    <section className="pet-page" aria-label="智能桌宠">
      <div className={`pet-hero pet-tone-${mood.tone}`}>
        <div className="pet-stage" aria-hidden="true">
          <div className="pet-stars">
            <span />
            <span />
            <span />
            <span />
          </div>
          <WhaleSprite animation={busy ? 'running' : animation} />
          <div className="pet-shadow" />
        </div>
        <div className="pet-copy">
          <h1>{pet.name}</h1>
          <p className="pet-status-line">
            今天心情 <b>{mood.label}</b>，亲密度 <b>{pet.bond}</b>
          </p>
          <div className="pet-speech" aria-live="polite">
            <MessageCircle size={16} />
            <span>{speech}</span>
          </div>
          <div className="pet-stats">
            {bars.map((bar) => (
              <div className="pet-stat" key={bar.label}>
                <div className="pet-stat-head">
                  <span>
                    <bar.icon size={13} /> {bar.label}
                  </span>
                  <b>{bar.value}</b>
                </div>
                <div className={`pet-bar pet-bar-${bar.tone}`}>
                  <span style={{ '--progress': bar.value / 100 } as CSSProperties} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="pet-actions" role="group" aria-label="照顾桌宠">
        <button className="pet-action" onClick={() => interact('pet')}>
          <span className="pet-action-icon mood">
            <Heart size={19} />
          </span>
          <b>摸摸头</b>
          <small>心情 +6</small>
        </button>
        <button className="pet-action" onClick={() => interact('feed')}>
          <span className="pet-action-icon energy">
            <Utensils size={19} />
          </span>
          <b>喂点东西</b>
          <small>精力 +18</small>
        </button>
        <button className="pet-action" onClick={() => interact('play')}>
          <span className="pet-action-icon play">
            <Sparkles size={19} />
          </span>
          <b>一起玩</b>
          <small>心情 +10</small>
        </button>
        <button className="pet-action" onClick={() => interact('rest')}>
          <span className="pet-action-icon rest">
            <Moon size={19} />
          </span>
          <b>让它休息</b>
          <small>精力 +22</small>
        </button>
      </div>

      <section className="pet-chat surface">
        <div className="section-title">
          <MessageCircle size={20} />
          <h2>和大肥鱼聊聊</h2>
          <button
            className="text-link push-right pet-reset"
            onClick={reset}
            onBlur={() => setResetting(false)}
          >
            <RefreshCw size={13} />
            {resetting ? '确认重置' : '重新认识'}
          </button>
        </div>
        <p className="muted">
          摸摸、喂食会记住状态；聊天由当前选择的 DeepSeek 连接生成，不会执行现实操作。
        </p>
        <div className="pet-chat-log" ref={chatRef} aria-live="polite">
          {messages.map((message) => (
            <div className={`pet-message ${message.role}`} key={message.id}>
              <span className="pet-message-author">{message.role === 'pet' ? pet.name : '我'}</span>
              <p>{message.text}</p>
            </div>
          ))}
          {busy && (
            <div className="pet-message pet">
              <span className="pet-message-author">{pet.name}</span>
              <p className="pet-typing">
                <LoaderCircle className="spin" size={14} /> 正在想怎么回答…
              </p>
            </div>
          )}
        </div>
        {!aiConfigured && (
          <div className="info-banner pet-ai-banner">
            <Sparkles size={18} />
            <span>连接个人服务器或配置本机 DeepSeek Key 后，大肥鱼就能和你聊天。</span>
            <button className="text-link" onClick={openSettings}>
              去设置 <ArrowRight size={14} />
            </button>
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="pet-compose">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            maxLength={2000}
            rows={2}
            placeholder="今天过得怎么样？"
            aria-label="和桌宠聊天"
          />
          <button
            className="primary pet-send"
            disabled={!input.trim() || busy}
            onClick={() => void send()}
            aria-label="发送"
          >
            {busy ? <LoaderCircle className="spin" size={18} /> : <Send size={18} />}
          </button>
        </div>
      </section>
    </section>
  );
}
