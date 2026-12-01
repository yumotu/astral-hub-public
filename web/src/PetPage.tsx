import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Heart,
  LoaderCircle,
  MessageCircle,
  Moon,
  PawPrint,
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
    let frame = 0;
    let last = performance.now();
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

    paint(0);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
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

const DEFAULT_OVERLAY_POSITION: PetOverlayPosition = { right: 24, bottom: 20 };

function loadOverlayPosition(key: string): PetOverlayPosition {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      right:
        typeof value.right === 'number' && Number.isFinite(value.right)
          ? Math.max(8, Math.round(value.right))
          : DEFAULT_OVERLAY_POSITION.right,
      bottom:
        typeof value.bottom === 'number' && Number.isFinite(value.bottom)
          ? Math.max(8, Math.round(value.bottom))
          : DEFAULT_OVERLAY_POSITION.bottom,
    };
  } catch {
    return DEFAULT_OVERLAY_POSITION;
  }
}

/** Floating whale companion shared by the non-pet pages. */
export function PetOverlay({
  scope,
  page,
  onOpen,
}: {
  scope: string;
  page: string;
  onOpen: () => void;
}) {
  const positionKey = useMemo(() => scopedStorageKey('pet-overlay', scope), [scope]);
  const [position, setPosition] = useState<PetOverlayPosition>(() => loadOverlayPosition(positionKey));
  const [hovered, setHovered] = useState(false);
  const dragRef = useRef<
    (PetOverlayPosition & { startX: number; startY: number }) | null
  >(null);
  const draggedRef = useRef(false);

  useEffect(() => {
    setPosition(loadOverlayPosition(positionKey));
  }, [positionKey]);

  useEffect(() => {
    try {
      localStorage.setItem(positionKey, JSON.stringify(position));
    } catch {
      // A failed position save must not affect navigation or the pet page.
    }
  }, [position, positionKey]);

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
  const personalChat = page === 'superagent' || page === 'focus-radar';

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      ...position,
      startX: event.clientX,
      startY: event.clientY,
    };
    draggedRef.current = false;
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) draggedRef.current = true;
    setPosition({
      right: Math.max(8, Math.min(window.innerWidth - 48, drag.right - dx)),
      bottom: Math.max(8, Math.min(window.innerHeight - 48, drag.bottom - dy)),
    });
  }

  function onPointerUp() {
    dragRef.current = null;
  }

  return (
    <div
      className={`pet-overlay${hovered ? ' is-hovered' : ''}${personalChat ? ' in-personal-chat' : ''}`}
      style={{ right: position.right, bottom: position.bottom }}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div
        className="pet-overlay-sprite"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={() => {
          if (!draggedRef.current) onOpen();
        }}
        role="button"
        tabIndex={0}
        aria-label="打开大肥鱼桌宠"
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') onOpen();
        }}
      >
        <WhaleSprite animation={animation} />
      </div>
      {hovered && (
        <div className="pet-overlay-panel" role="status">
          <strong>大肥鱼</strong>
          <span>{pageLabel} · 在线</span>
          <small>拖动调整位置，点击打开桌宠</small>
        </div>
      )}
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
          <span className="eyebrow">YOUR LITTLE COMPANION</span>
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
                  <span style={{ width: `${bar.value}%` }} />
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
