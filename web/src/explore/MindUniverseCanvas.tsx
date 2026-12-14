/** @deprecated 探索页暂未挂载知识宇宙界面。保留画布实现，供恢复入口时使用。 */
import { ArrowLeft, ArrowUpRight, RotateCcw } from 'lucide-react';
import {
  useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type PointerEvent,
} from 'react';
import { useBackLayer } from '../back-navigation';

type MindNode = {
  id: string;
  highlightId: string;
  label: string;
  explanation: string;
  createdAt: string;
};

export type MindUniverseCanvasProps = {
  nodes: MindNode[];
  highlightedNodeId?: string;
  onOpenAnchor: (node: MindNode) => void;
  onClose: () => void;
};

const INITIAL_ROTATION = { yaw: 0.2, pitch: -0.1 };
const FULL_CIRCLE = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const STARS = Array.from({ length: 76 }, (_, i) => ({
  x: (i * 0.61803398875) % 1,
  y: ((i + 1) * 0.38196601125 + Math.sin(i * 1.7)) % 1,
  radius: i % 7 === 0 ? 1.2 : 0.65,
}));

function positions(count: number, width: number, height: number, { yaw, pitch }: typeof INITIAL_ROTATION) {
  if (!width || !height) return [];
  const radius = Math.max(0, Math.min(width, height) * 0.42 - 24);
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
  const cosX = Math.cos(pitch), sinX = Math.sin(pitch);
  return Array.from({ length: count }, (_, index) => {
    const vertical = 1 - 2 * ((0.36 + index * 0.61803398875) % 1);
    const ring = Math.sqrt(1 - vertical * vertical);
    const angle = GOLDEN_ANGLE * index + 0.3;
    const x = ring * Math.sin(angle);
    const z = ring * Math.cos(angle);
    const rz = z * cosY - x * sinY;
    const depth = vertical * sinX + rz * cosX;
    const scale = 1 / (1 - depth * 0.18);
    return {
      x: width / 2 + (x * cosY + z * sinY) * radius * scale,
      y: height / 2 + (vertical * cosX - rz * sinX) * radius * scale,
      depth,
    };
  });
}

type Drag = {
  id: number;
  x: number;
  y: number;
  rotation: typeof INITIAL_ROTATION;
  moved: boolean;
};

export default function MindUniverseCanvas(props: MindUniverseCanvasProps) {
  return <MindUniverse key={props.highlightedNodeId} {...props} />;
}

function MindUniverse({ nodes, highlightedNodeId, onOpenAnchor, onClose }: MindUniverseCanvasProps) {
  const headingId = useId();
  const mapLabelId = useId();
  const mapDescriptionId = useId();
  const inspectorId = useId();
  const backButton = useRef<HTMLButtonElement>(null);
  const sky = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const starButtons = useRef(new Map<string, HTMLButtonElement>());
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0, pixelRatio: 1 });
  const [rotation, setRotation] = useState(INITIAL_ROTATION);
  const [dragging, setDragging] = useState(false);
  const [selectedId, setSelectedId] = useState(highlightedNodeId);
  const selected = nodes.find((node) => node.id === selectedId) ?? nodes[0];
  const { width, height, pixelRatio } = size;
  const projected = useMemo(
    () => positions(nodes.length, width, height, rotation),
    [nodes.length, width, height, rotation],
  );

  useBackLayer(true, onClose, 80);

  useLayoutEffect(() => {
    backButton.current?.focus({ preventScroll: true });
    const viewport = sky.current;
    if (!viewport) return;
    const measure = () => {
      const { width, height } = viewport.getBoundingClientRect();
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      setSize((current) =>
        current.width === width && current.height === height && current.pixelRatio === pixelRatio
          ? current : { width, height, pixelRatio },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  useLayoutEffect(() => {
    const scene = canvas.current;
    if (!scene || !width || !height) return;
    scene.width = Math.round(width * pixelRatio);
    scene.height = Math.round(height * pixelRatio);
    const ctx = scene.getContext('2d');
    if (!ctx) return;
    ctx.scale(pixelRatio, pixelRatio);
    ctx.fillStyle = 'rgba(205, 215, 251, .50)';
    for (const star of STARS) {
      ctx.beginPath();
      ctx.arc(star.x * width, (star.y + 1) % 1 * height, star.radius, 0, FULL_CIRCLE);
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(163, 179, 237, .26)';
    for (const ring of [0.19, 0.32, 0.45]) {
      const radius = Math.min(width, height) * ring;
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, radius, 0, FULL_CIRCLE);
      ctx.stroke();
    }
  }, [width, height, pixelRatio]);

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, rotation, moved: false };
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      current.moved = true;
      suppressClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }
    setRotation({
      yaw: (current.rotation.yaw + dx * 0.012) % FULL_CIRCLE,
      pitch: Math.max(-1.4, Math.min(1.4, current.rotation.pitch + dy * 0.012)),
    });
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  function pickWithKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = nodes.length;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp': next = (index + count - 1) % count; break;
      case 'ArrowRight':
      case 'ArrowDown': next = (index + 1) % count; break;
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      default: return;
    }
    event.preventDefault();
    const id = nodes[next].id;
    setSelectedId(id);
    starButtons.current.get(id)?.focus({ preventScroll: true });
  }

  return (
    <section className="explore-mind-universe" aria-labelledby={headingId}>
      <style>{styles}</style>
      <header className="explore-mind-heading">
        <div>
          <h2 id={headingId}>思维宇宙</h2>
          <p>{nodes.length} 个知识锚点</p>
        </div>
        <button ref={backButton} type="button" onClick={onClose}>
          <ArrowLeft size={16} aria-hidden="true" /> 返回探索
        </button>
      </header>
      <div className="explore-mind-layout">
        <div className="explore-mind-map">
          <div className="explore-mind-controls">
            <span id={mapLabelId}>星图</span>
            {nodes.length > 0 && (
              <button type="button" onClick={() => setRotation(INITIAL_ROTATION)}>
                <RotateCcw size={14} aria-hidden="true" /> 重置视角
              </button>
            )}
          </div>
          <div
            ref={sky}
            className="explore-mind-sky"
            data-interactive={nodes.length > 0 || undefined}
            data-dragging={dragging || undefined}
            data-no-panel-swipe=""
            role="group"
            aria-labelledby={mapLabelId}
            aria-describedby={nodes.length > 0 ? mapDescriptionId : undefined}
            onPointerDown={nodes.length > 0 ? pointerDown : undefined}
            onPointerMove={pointerMove}
            onPointerUp={pointerEnd}
            onPointerCancel={pointerEnd}
            onLostPointerCapture={pointerEnd}
            onPointerLeave={(event) => { if (!drag.current?.moved) pointerEnd(event); }}
            onClickCapture={(event) => {
              if (event.detail && suppressClick.current) {
                suppressClick.current = false;
                event.stopPropagation();
              }
            }}
          >
            <canvas ref={canvas} aria-hidden="true" />
            {projected.map(({ x, y, depth }, index) => {
              const node = nodes[index];
              const active = node.id === selected?.id;
              return (
                <button
                  key={node.id}
                  ref={(button) => {
                    if (button) starButtons.current.set(node.id, button);
                    else starButtons.current.delete(node.id);
                  }}
                  type="button"
                  className="explore-mind-star"
                  aria-label={node.label}
                  title={node.label}
                  aria-pressed={active}
                  aria-controls={inspectorId}
                  data-new={node.id === highlightedNodeId || undefined}
                  tabIndex={active ? 0 : -1}
                  style={{ left: x, top: y, zIndex: active ? 5 : 1 + Math.round((depth + 1) * 1.5) }}
                  onClick={() => setSelectedId(node.id)}
                  onKeyDown={(event) => pickWithKey(event, index)}
                />
              );
            })}
            {!nodes.length && <p className="explore-mind-empty">完成一次费曼复述，就能点亮第一颗星。</p>}
          </div>
          {nodes.length > 0 && (
            <p className="explore-mind-hint" id={mapDescriptionId}>拖动旋转星图。聚焦星点后，可用方向键切换锚点。</p>
          )}
        </div>
        {selected && (
          <aside className="explore-mind-inspector" id={inspectorId} aria-label="知识锚点检视">
            {nodes.length > 1 && (
              <label className="explore-mind-picker">
                选择锚点
                <select value={selected.id} onChange={(event) => setSelectedId(event.target.value)}>
                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.label}</option>)}
                </select>
              </label>
            )}
            {selected.id === highlightedNodeId && <p className="explore-mind-new">刚刚点亮</p>}
            <h3>{selected.label}</h3>
            <p className="explore-mind-explanation">{selected.explanation}</p>
            <button type="button" className="explore-mind-action" onClick={() => onOpenAnchor(selected)}>
              从此锚点开新卡 <ArrowUpRight size={17} aria-hidden="true" />
            </button>
          </aside>
        )}
      </div>
    </section>
  );
}

const styles = `
  .explore-mind-universe { min-width: 0; display: grid; gap: 14px; color: var(--text); }
  .explore-mind-universe h2, .explore-mind-universe h3, .explore-mind-universe p { margin: 0; }
  .explore-mind-heading, .explore-mind-controls { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .explore-mind-heading { flex-wrap: wrap; }
  .explore-mind-heading h2 { font-size: clamp(20px, 3vw, 26px); }
  .explore-mind-heading p, .explore-mind-hint, .explore-mind-picker { font-size: 13px; color: var(--muted); }
  .explore-mind-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 260px); gap: 14px; align-items: start; }
  .explore-mind-layout:not(:has(.explore-mind-inspector)) { grid-template-columns: minmax(0, 1fr); }
  .explore-mind-map, .explore-mind-inspector {
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: 18px;
    background: var(--surface);
    overflow: hidden;
  }
  .explore-mind-controls { min-height: 49px; padding: 4px 12px; font-weight: 600; }
  .explore-mind-sky {
    position: relative;
    isolation: isolate;
    height: clamp(270px, 50dvh, 510px);
    overflow: hidden;
    background: radial-gradient(ellipse at 50% 52%,
      color-mix(in srgb, #2b365f 86%, var(--accent)), #141830 65%, #0f1227);
    color: #f3f4ff;
  }
  .explore-mind-sky[data-interactive] { touch-action: none; cursor: grab; }
  .explore-mind-sky[data-dragging], .explore-mind-sky[data-dragging] button { cursor: grabbing; }
  .explore-mind-sky canvas { position: absolute; inset: 0; display: block; width: 100%; height: 100%; pointer-events: none; }
  .explore-mind-universe button:not(.explore-mind-star), .explore-mind-picker select {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 10px;
    border-radius: 10px;
    border: 1px solid var(--border);
    color: var(--text);
    background: var(--surface-content, var(--surface));
  }
  .explore-mind-universe :is(button, select):focus-visible { outline: 2px solid var(--focus-ring, var(--accent)); outline-offset: 2px; }
  .explore-mind-universe button.explore-mind-star {
    position: absolute;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    transform: translate(-50%, -50%);
  }
  .explore-mind-star::before {
    content: '';
    position: absolute;
    inset: 50% auto auto 50%;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    transform: translate(-50%, -50%);
    background: #e4e9ff;
    box-shadow: 0 0 10px 3px #a5b3f988, 0 0 28px 6px #a5b3f943;
  }
  .explore-mind-star[data-new]::before {
    background: #ffdfab;
    box-shadow: 0 0 10px 4px #ffc584ad, 0 0 28px 6px #ffc58460;
  }
  .explore-mind-star[aria-pressed="true"]::after {
    content: '';
    position: absolute;
    inset: 10px;
    border-radius: 50%;
    border: 1px solid #e4e9ff;
  }
  .explore-mind-star[data-new][aria-pressed="true"]::after { border-color: #ffdfab; }
  .explore-mind-sky button.explore-mind-star:focus-visible { outline-color: #fff; outline-offset: -3px; }
  .explore-mind-universe .explore-mind-empty {
    position: absolute; inset: 50% 10px auto; transform: translateY(-50%); text-align: center;
    color: inherit; padding: 8px; background: #141830e8; border-radius: 8px;
  }
  .explore-mind-hint { padding: 8px 12px 10px; }
  .explore-mind-inspector { display: grid; gap: 12px; padding: 14px; overflow-wrap: anywhere; }
  .explore-mind-picker { display: grid; gap: 4px; grid-template-columns: minmax(0, 1fr); }
  .explore-mind-picker select { width: 100%; font-size: 16px; }
  .explore-mind-inspector h3 { font-size: 17px; line-height: 1.35; }
  .explore-mind-new { color: var(--text); font-size: 13px; font-weight: 600; }
  .explore-mind-explanation { max-height: 260px; overflow: auto; white-space: pre-wrap; line-height: 1.55; }
  .explore-mind-universe .explore-mind-inspector button.explore-mind-action {
    color: var(--on-accent);
    background: var(--accent);
    border-color: transparent;
    font-weight: 600;
  }
  @media (max-width: 1000px) {
    .explore-mind-layout { grid-template-columns: minmax(0, 1fr); }
  }
  @media (max-width: 560px) {
    .explore-mind-sky { height: clamp(240px, 34dvh, 310px); }
  }
`;
