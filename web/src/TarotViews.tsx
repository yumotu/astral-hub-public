import React, { useState, useEffect, useRef } from 'react';
import { useOptionalMobilePanels } from './MobilePanels';
import { PageSectionPanel } from './PageSectionPanel';
import { useBackLayer } from './back-navigation';
import {
  Sparkles,
  BookOpen,
  ArrowUpRight,
  ArrowRight,
  RefreshCw,
  Check,
  X,
  Download,
  Trash2,
  LoaderCircle,
  Sun,
  Shield,
  Search,
  WandSparkles,
  ChevronLeft,
  LayoutGrid,
  CircleAlert,
} from 'lucide-react';
import { deck, spreads, localDraw, dateLabel } from './data';
import type { Page, Reading, Settings, Spread } from './types';
import { interpretReading, tarotQuestions } from './ai';
import { CardVisual } from './Cards';
import type { DeckTheme } from './Cards';

function CardBack({ small = false }: { small?: boolean }) {
  return (
    <img
      className={`card-back-image ${small ? 'small' : ''}`}
      src="./cards/back.svg"
      alt="星屿牌背 · 星轨与月相"
      draggable={false}
    />
  );
}
function FaceCard({ card, index }: { card: Reading['cards'][number]; index: number }) {
  return (
    <div className="face-wrap" style={{ animationDelay: `${index * 0.12}s` }}>
      <div className="position-label">
        0{index + 1} <span>{card.position}</span>
      </div>
      <CardVisual id={card.id} className={card.reversed ? 'is-reversed' : ''} />
      <span className="orientation">
        {card.reversed ? '逆位 · 换一个角度' : '正位 · 顺着这份能量'}
      </span>
    </div>
  );
}

const TAROT_TABS = [
  { id: 'tarot', label: '抽牌', description: '选牌阵，提出问题', icon: WandSparkles },
  { id: 'gallery', label: '图鉴', description: '78 张牌的含义', icon: LayoutGrid },
  { id: 'history', label: '手记', description: '每次占卜的记录', icon: BookOpen },
] as const;
export type TarotTab = (typeof TAROT_TABS)[number]['id'];

/** 抽牌、图鉴、手记三个分页共用的页头和分段标签。 */
export function TarotHeader({
  page,
  counts,
  syncLabel,
  theme,
  navigate,
  focusTab,
}: {
  page: TarotTab;
  counts: { gallery: number; history: number };
  syncLabel: string;
  theme: DeckTheme;
  navigate: (page: Page) => void;
  /** 方向键切换分页后，把焦点移到新的标签上。 */
  focusTab: { current: boolean };
}) {
  const mobilePanels = useOptionalMobilePanels();
  const index = TAROT_TABS.findIndex((t) => t.id === page);
  const head =
    page === 'tarot'
      ? {
          eyebrow: 'A LITTLE CLARITY WITHIN',
          title: ['向内看，', '答案自会浮现。'],
          sub: '让一场小小的抽牌，成为与自己认真对话的开始。',
        }
      : page === 'gallery'
        ? {
            eyebrow:
              theme === 'classic'
                ? 'RIDER · WAITE · SMITH · CLASSIC TAROT'
                : 'THE INNER CONSTELLATION · ORIGINAL TAROT',
            title: ['一副牌，', '七十八种看见。'],
            sub:
              theme === 'classic'
                ? '人物、旅途与古老象征。用经典韦特的七十八幅场景，重新看见此刻。'
                : '星屿 · 内在星图。以星轨、自然与古老符号，描绘属于此刻的内心风景。',
          }
        : {
            eyebrow: 'LITTLE NOTES, GENTLE GROWTH',
            title: ['把每次看见，', '留给以后的自己。'],
            sub: `共 ${counts.history} 篇手记 · ${syncLabel}`,
          };
  useEffect(() => {
    if (!focusTab.current) return;
    focusTab.current = false;
    document.getElementById(`tarot-tab-${page}`)?.focus();
  }, []);
  function tabKeys(e: React.KeyboardEvent) {
    const last = TAROT_TABS.length - 1;
    const target =
      e.key === 'ArrowRight'
        ? Math.min(last, index + 1)
        : e.key === 'ArrowLeft'
          ? Math.max(0, index - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : index;
    if (target === index) return;
    e.preventDefault();
    focusTab.current = true;
    navigate(TAROT_TABS[target].id);
  }
  return (
    <>
      {mobilePanels && (
        <PageSectionPanel
          title="塔罗栏目"
          trigger={TAROT_TABS[index]?.label ?? '抽牌'}
          sections={TAROT_TABS.map(({ id, label, description, icon: Icon }) => ({
            id,
            label,
            description,
            icon: <Icon size={19} aria-hidden="true" />,
            ...(id === 'gallery'
              ? { count: counts.gallery }
              : id === 'history'
                ? { count: counts.history }
                : {}),
          }))}
          active={page}
          onSelect={(id) => navigate(id as TarotTab)}
        />
      )}
      <header className="tarot-head">
        <div className="eyebrow">
          <span aria-hidden="true" />
          {head.eyebrow}
        </div>
        <h1 className="tarot-title">
          <span>{head.title[0]}</span> <em>{head.title[1]}</em>
        </h1>
        <p>{head.sub}</p>
      </header>
      <div
        className="tarot-tabs"
        role="tablist"
        aria-label="塔罗功能"
        style={{ '--tab': index } as React.CSSProperties}
      >
        <span className="tarot-tabs-pill" aria-hidden="true" />
        {TAROT_TABS.map((t) => (
          <button
            key={t.id}
            id={`tarot-tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={page === t.id}
            aria-controls="tarot-panel"
            tabIndex={page === t.id ? 0 : -1}
            className="tarot-tab"
            onClick={() => navigate(t.id)}
            onKeyDown={tabKeys}
          >
            {t.id === 'tarot' ? (
              <WandSparkles aria-hidden="true" />
            ) : t.id === 'gallery' ? (
              <LayoutGrid aria-hidden="true" />
            ) : (
              <BookOpen aria-hidden="true" />
            )}
            <span>{t.label}</span>
            {t.id !== 'tarot' && (
              <span className="tarot-tab-count page-num">
                {t.id === 'gallery' ? counts.gallery : counts.history}
              </span>
            )}
          </button>
        ))}
      </div>
    </>
  );
}

export function Tarot({
  aiConfigured,
  settings,
  save,
  openSettings,
}: {
  aiConfigured: boolean;
  settings: Settings;
  save: (r: Reading) => void;
  openSettings: () => void;
}) {
  const [spread, setSpread] = useState<Spread>('three');
  const [question, setQuestion] = useState('');
  const [reading, setReading] = useState<Reading | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [phase, setPhase] = useState<'idle' | 'drawing' | 'revealed' | 'result'>('idle');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const resultRef = useRef<HTMLElement>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suggestionState, setSuggestionState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  const [suggestionError, setSuggestionError] = useState('');
  const suggestionRequest = useRef(0);
  const previousSuggestions = useRef<string[]>([]);
  async function refreshSuggestions() {
    if (!aiConfigured) return;
    const request = ++suggestionRequest.current;
    setSuggestionState('loading');
    setSuggestionError('');
    try {
      const result = await tarotQuestions(settings, previousSuggestions.current);
      if (suggestionRequest.current !== request) return;
      previousSuggestions.current = result.questions;
      setSuggestions(result.questions);
      setSuggestionState('ready');
    } catch (e) {
      if (suggestionRequest.current !== request) return;
      setSuggestionState('error');
      setSuggestionError((e as Error).message);
    }
  }
  useEffect(() => {
    previousSuggestions.current = [];
    setSuggestions([]);
    if (aiConfigured) void refreshSuggestions();
    else {
      setSuggestionState('idle');
      setSuggestionError('');
    }
    return () => {
      suggestionRequest.current++;
    };
  }, [
    aiConfigured,
    settings.aiMode,
    settings.model,
    settings.aiScope,
    settings.sessionToken,
    settings.url,
    settings.apiKey,
  ]);
  const count = spreads[spread].positions.length;
  async function start() {
    if (!question.trim()) return;
    setError('');
    setBusy('shuffle');
    try {
      const r = localDraw(question.trim(), spread);
      setReading(r);
      setSelected([]);
      setPhase('drawing');
      setSaved(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  function pick(index: number) {
    if (phase !== 'drawing' || selected.includes(index) || selected.length >= count) return;
    const next = [...selected, index];
    setSelected(next);
    if (next.length === count) setPhase('revealed');
  }
  async function analyze() {
    if (!reading) return;
    setBusy('analyze');
    setError('');
    try {
      const r = await interpretReading(
        settings,
        saved ? { ...reading, id: crypto.randomUUID() } : reading,
      );
      setReading(r);
      setPhase('result');
      save(r);
      setSaved(true);
      setTimeout(
        () => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        100,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  function localResult() {
    if (!reading) return;
    setPhase('result');
    if (!saved) {
      save(reading);
      setSaved(true);
    }
    setTimeout(
      () => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      100,
    );
  }
  function reset() {
    setPhase('idle');
    setReading(null);
    setSelected([]);
    setError('');
    setSaved(false);
    void refreshSuggestions();
  }
  const drawing = phase === 'idle' || phase === 'drawing';
  return (
    <div className="tarot-draw-page" data-phase={phase}>
      <div className="tarot-layout">
        <div className="tarot-column">
          <section className="page-card tarot-card" aria-labelledby="tarot-intention-title">
            <div className="page-card-head">
              <span className="tarot-step page-num" aria-hidden="true">
                01
              </span>
              <h2 id="tarot-intention-title">留一个问题给自己</h2>
              <small className="tarot-head-label">THE INTENTION</small>
            </div>
            <div className="tarot-card-body">
              <div className="tarot-field-head">
                <label className="tarot-label" htmlFor="question">
                  此刻，你想探索什么？
                </label>
                <span className="tarot-note page-num">{question.length} / 1000</span>
              </div>
              <textarea
                id="question"
                className="standard-input tarot-question"
                maxLength={1000}
                value={question}
                disabled={phase !== 'idle'}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={'关于关系、成长、未来的选择……\n也可以，只是想听听此刻的自己。'}
              />
              <div className="tarot-subhead">
                <span id="tarot-suggestions-label">
                  {suggestionState === 'loading' ? '正在生成推荐问题…' : 'AI 推荐问题'}
                </span>
                <button
                  type="button"
                  className="page-link"
                  onClick={() => void refreshSuggestions()}
                  disabled={!aiConfigured || phase !== 'idle' || suggestionState === 'loading'}
                >
                  <RefreshCw size={14} className={suggestionState === 'loading' ? 'spin' : ''} />
                  换一组
                </button>
              </div>
              {aiConfigured && (
                <div
                  className="tarot-chips"
                  aria-labelledby="tarot-suggestions-label"
                  aria-busy={suggestionState === 'loading'}
                >
                  {suggestionState === 'loading' && !suggestions.length ? (
                    <>
                      <span className="tarot-chip tarot-chip-sk page-sk" />
                      <span className="tarot-chip tarot-chip-sk page-sk" />
                      <span className="tarot-chip tarot-chip-sk page-sk" />
                    </>
                  ) : (
                    suggestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        className="tarot-chip"
                        disabled={phase !== 'idle'}
                        onClick={() => setQuestion(q)}
                      >
                        <span>{q}</span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    ))
                  )}
                </div>
              )}
              {suggestionError && (
                <p className="page-help" role="status">
                  <CircleAlert size={14} aria-hidden="true" />
                  <span>{suggestionError}</span>
                </p>
              )}
              {!aiConfigured && (
                <p className="page-help" role="status">
                  <span>
                    连接 AI 后自动生成推荐问题，也可以直接输入。{' '}
                    <button type="button" className="page-link" onClick={openSettings}>
                      连接设置
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </button>
                  </span>
                </p>
              )}
              <div className="tarot-field-head">
                <span className="tarot-label" id="tarot-spread-label">
                  选择你的牌阵
                </span>
                <span className="tarot-note">78 张完整牌组 · 含正逆位</span>
              </div>
              <div
                className="tarot-spreads"
                role="radiogroup"
                aria-labelledby="tarot-spread-label"
              >
                {(['single', 'three'] as Spread[]).map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    aria-checked={spread === s}
                    className="tarot-spread"
                    disabled={phase !== 'idle'}
                    onClick={() => setSpread(s)}
                  >
                    <span className={`tarot-spread-mini ${s}`} aria-hidden="true">
                      <i />
                      {s === 'three' && (
                        <>
                          <i />
                          <i />
                        </>
                      )}
                    </span>
                    <span className="tarot-spread-copy">
                      <b>{spreads[s].name}</b>
                      <small>{s === 'three' ? '过去 · 现在 · 未来' : '一张牌，一份此刻的指引'}</small>
                    </span>
                    <span className="tarot-radio" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
            <div className="tarot-card-foot">
              <span className="tarot-foot-note">
                <Shield size={14} aria-hidden="true" />
                属于你的问题，留在你的空间
              </span>
              {phase === 'idle' && (
                <button
                  type="button"
                  className="primary"
                  disabled={!question.trim() || !!busy}
                  onClick={start}
                >
                  {busy ? (
                    <LoaderCircle size={16} className="spin" aria-hidden="true" />
                  ) : (
                    <Sparkles size={16} aria-hidden="true" />
                  )}
                  {busy ? '正在洗牌' : '开始抽牌'}
                </button>
              )}
            </div>
          </section>

          <section
            ref={resultRef}
            className="page-card tarot-card"
            aria-labelledby="tarot-draw-title"
          >
            <div className="page-card-head">
              <span className="tarot-step page-num" aria-hidden="true">
                02
              </span>
              <h2 id="tarot-draw-title">
                {phase === 'idle'
                  ? '让直觉，选一张牌'
                  : phase === 'drawing'
                    ? `轻触牌面，选出 ${count} 张牌`
                    : '你抽到的，是此刻的回声'}
              </h2>
              <small>
                {phase === 'drawing'
                  ? `${selected.length} / ${count} 张已选`
                  : phase === 'idle'
                    ? '静心 · 默念 · 抽牌'
                    : `${spreads[reading?.spread || spread].name} · ${reading?.cards.length ?? count} 张牌`}
              </small>
            </div>
            <div className="tarot-card-body tarot-draw-body" data-phase={phase}>
              {drawing ? (
                <>
                  <div className={`card-fan ${phase === 'drawing' ? 'selectable' : ''}`}>
                    {Array.from({ length: 7 }, (_, i) => (
                      <button
                        key={i}
                        type="button"
                        className={`fan-card ${selected.includes(i) ? 'picked' : ''}`}
                        style={{ '--i': i - 3 } as React.CSSProperties}
                        disabled={phase !== 'drawing' || selected.includes(i)}
                        onClick={() => pick(i)}
                        aria-label={`抽取第 ${i + 1} 张牌`}
                      >
                        <CardBack />
                        {selected.includes(i) && (
                          <span className="picked-label">
                            <Check size={17} aria-hidden="true" />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                  <p className="tarot-callout">
                    <Sparkles size={15} aria-hidden="true" />
                    {phase === 'idle'
                      ? '把问题轻放在心里，准备好了就开始吧。'
                      : '没有标准答案，选择让你停留的那张。'}
                  </p>
                  {phase === 'drawing' && (
                    <button type="button" className="page-link" onClick={reset}>
                      <RefreshCw size={14} aria-hidden="true" />
                      重新整理思绪
                    </button>
                  )}
                </>
              ) : (
                reading && (
                  <ReadingView
                    reading={reading}
                    actions={
                      <>
                        <button
                          type="button"
                          className="primary"
                          disabled={!!busy || !aiConfigured}
                          onClick={analyze}
                        >
                          {busy === 'analyze' ? (
                            <LoaderCircle size={16} className="spin" aria-hidden="true" />
                          ) : (
                            <Sparkles size={16} aria-hidden="true" />
                          )}
                          {busy === 'analyze'
                            ? '正在细读你的牌阵…'
                            : saved && reading.source === 'deepseek'
                              ? '重新生成解读'
                              : 'DeepSeek 为我解读'}
                        </button>
                        {saved ? (
                          <span className="page-pill" data-tone="success" role="status">
                            已存入手记
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="secondary"
                            disabled={!!busy}
                            onClick={localResult}
                          >
                            查看本地牌义并保存
                          </button>
                        )}
                        <button type="button" className="page-link" disabled={!!busy} onClick={reset}>
                          <RefreshCw size={14} aria-hidden="true" />
                          新的一次抽牌
                        </button>
                      </>
                    }
                  >
                    {!aiConfigured && (
                      <p className="page-help">
                        <span>
                          {settings.aiMode === 'server'
                            ? '连接个人服务器后即可解读；API Key 由服务器保管。'
                            : '在本机填写 DeepSeek 密钥，即可直连解读。'}{' '}
                          <button type="button" className="page-link" onClick={openSettings}>
                            去设置
                            <ArrowUpRight size={14} aria-hidden="true" />
                          </button>
                        </span>
                      </p>
                    )}
                  </ReadingView>
                )
              )}
              {error && (
                <p className="page-alert" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="tarot-card-foot">
              <span className="tarot-foot-note">
                塔罗是一面镜子，帮助你看见可能；人生的方向，始终由你掌握。
              </span>
            </div>
          </section>
        </div>
        <aside className="tarot-moment" aria-hidden="true">
          <div className="moment-top">
            <Sun size={18} />
            <span>A MOMENT FOR YOU</span>
            <span><Sparkles size={15} /></span>
          </div>
          <h3>
            先深呼吸，
            <br />
            再听见心里的声音。
          </h3>
          <p>
            不必急着找到正确答案。
            <br />
            把注意力轻轻带回自己，
            <br />
            让直觉带你走近此刻。
          </p>
          <div className="moment-art">
            <div className="moon-shape" />
            <div className="horizon h1" />
            <div className="horizon h2" />
            <Sparkles className="mstar one" size={24} />
            <Sparkles className="mstar two" size={16} />
          </div>
          <small>THE UNIVERSE WITHIN YOU</small>
        </aside>
      </div>
    </div>
  );
}

/** 抽好的牌与对应的解读。宽度足够时牌面在左、解读在右，窄屏上下排列。 */
function ReadingView({
  reading,
  actions,
  children,
  showQuestion = true,
}: {
  reading: Reading;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  /** 手记详情已经把问题作为标题显示，不再重复一遍。 */
  showQuestion?: boolean;
}) {
  return (
    <div className="tarot-result" data-count={reading.cards.length}>
      {showQuestion && <p className="tarot-quote">“ {reading.question} ”</p>}
      <div className="tarot-result-grid">
        <div className="tarot-result-cards">
          <div className="revealed-cards">
            {reading.cards.map((c, i) => (
              <FaceCard key={c.id} card={c} index={i} />
            ))}
          </div>
        </div>
        <div className="tarot-result-body">
          <ReadingDetail reading={reading} />
          {actions && <div className="tarot-actions">{actions}</div>}
          {children}
        </div>
      </div>
    </div>
  );
}

function ReadingDetail({ reading }: { reading: Reading }) {
  const ai = !!reading.analysis;
  return (
    <section className="tarot-reading" aria-label={ai ? '给你的解读' : '来自牌面的提醒'}>
      <div className="page-card-head tarot-reading-head">
        <Sparkles size={16} aria-hidden="true" />
        <h2>{ai ? '给你的解读' : '来自牌面的提醒'}</h2>
        <span className="page-pill" data-tone={ai ? 'accent' : undefined}>
          {ai ? `AI 解读 · ${reading.model || 'AI'}` : '本地牌义 · 非 AI 解读'}
        </span>
      </div>
      <p className="tarot-summary">
        {reading.analysis?.summary ||
          '这些是牌面的象征词，试着观察：哪些与你的现状产生共鸣？哪些让你想换个角度看待问题？'}
      </p>
      <div className="tarot-interpretations">
        {reading.cards.map((c, i) => {
          const info = deck.find((d) => d.id === c.id)!;
          return (
            <article key={c.id}>
              <span className="tarot-interpretation-no page-num" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <div>
                <h3>
                  {reading.analysis?.cards[i]?.title ||
                    `${c.position} · ${info.name}（${c.reversed ? '逆位' : '正位'}）`}
                </h3>
                <p>
                  {reading.analysis?.cards[i]?.text || (c.reversed ? info.reversed : info.upright)}
                </p>
              </div>
            </article>
          );
        })}
      </div>
      {reading.analysis && (
        <div className="tarot-advice">
          <b>把启发，变成小小的行动</b>
          <ul>
            {reading.analysis.advice.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="tarot-reading-note">解读供娱乐与自我反思，请结合现实信息做出判断。</p>
    </section>
  );
}

export function History({
  readings,
  remove,
  start,
  sync,
  syncing,
}: {
  readings: Reading[];
  remove: (id: string) => void;
  start: () => void;
  sync: () => void;
  syncing: boolean;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Reading | null>(null);
  const [confirm, setConfirm] = useState('');
  const backRef = useRef<HTMLButtonElement>(null);
  // 打开详情的那篇手记：返回列表后把焦点还给它。
  const openerRef = useRef<string | null>(null);
  useBackLayer(!!selected, close, 40);
  function open(r: Reading) {
    openerRef.current = r.id;
    setSelected(r);
  }
  function close() {
    setSelected(null);
  }
  useEffect(() => {
    if (selected) backRef.current?.focus();
    else if (openerRef.current) {
      (document.querySelector(`.tarot-note[data-note="${openerRef.current}"] .tarot-note-open`) as HTMLButtonElement | null)?.focus();
      openerRef.current = null;
    }
  }, [selected]);
  function download() {
    const blob = new Blob(
      [JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), readings }, null, 2)],
      { type: 'application/json' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `astral-readings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  if (selected)
    return (
      <div className="tarot-history-detail">
        <button ref={backRef} type="button" className="page-link" onClick={close}>
          <ChevronLeft size={14} aria-hidden="true" />
          返回占卜手记
        </button>
        <section className="page-card tarot-card" aria-label="手记详情">
          <div className="tarot-card-body">
            <div className="tarot-note-meta">
              <time dateTime={selected.createdAt}>{dateLabel(selected.createdAt)}</time>
              <span>{spreads[selected.spread].name}</span>
              <span className="page-pill" data-tone={selected.source === 'deepseek' ? 'accent' : undefined}>
                {selected.source === 'deepseek' ? 'AI 解读' : '本地牌义'}
              </span>
            </div>
            <h2 className="tarot-note-title tarot-note-detail-title">{selected.question}</h2>
            <ReadingView reading={selected} showQuestion={false} />
          </div>
        </section>
      </div>
    );
  const list = readings.filter((r) =>
    (
      r.question + r.cards.map((c) => deck.find((d) => d.id === c.id)?.name).join('')
    ).includes(query.trim()),
  );
  return (
    <div className="tarot-history">
      <div className="tarot-toolbar">
        <div className="tarot-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="text"
            inputMode="search"
            aria-label="搜索占卜手记"
            placeholder="寻找一个问题或一张牌…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button type="button" className="secondary" onClick={download} disabled={!readings.length}>
          <Download size={16} aria-hidden="true" />
          导出
        </button>
        <button type="button" className="secondary" onClick={sync} disabled={syncing}>
          <RefreshCw className={syncing ? 'spin' : ''} size={16} aria-hidden="true" />
          {syncing ? '正在同步' : '同步记录'}
        </button>
      </div>
      {!readings.length ? (
        <div className="page-card">
          <div className="page-empty">
            <span className="page-empty-icon" aria-hidden="true">
              <BookOpen />
            </span>
            <strong>你的故事，从第一张牌开始</strong>
            <p>完成抽牌并保存解读后，会在这里留下一页。</p>
            <button type="button" className="primary" onClick={start}>
              开始一次抽牌
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : !list.length ? (
        <div className="page-card">
          <div className="page-empty">
            <span className="page-empty-icon" aria-hidden="true">
              <Search />
            </span>
            <strong>没有找到这篇手记</strong>
            <p>换个问题里的词，或者一张牌的名字试试。</p>
            <button type="button" className="secondary" onClick={() => setQuery('')}>
              清除搜索
            </button>
          </div>
        </div>
      ) : (
        <ul className="tarot-notes">
          {list.map((r) => (
            <li key={r.id} className="page-card tarot-note" data-note={r.id}>
              <div className="tarot-note-meta">
                <time dateTime={r.createdAt}>{dateLabel(r.createdAt)}</time>
                <span className="page-pill" data-tone={r.source === 'deepseek' ? 'accent' : undefined}>
                  {r.source === 'deepseek' ? 'AI 解读' : '本地牌义'}
                </span>
              </div>
              <button
                type="button"
                className="tarot-note-open"
                aria-label={`翻开手记：${r.question}`}
                onClick={() => open(r)}
              >
                <span className="tarot-note-title">{r.question}</span>
                <span className="tarot-note-cards">
                  {r.cards.map((c) => (
                    <span key={c.id} className="tarot-card-name">
                      <i aria-hidden="true"><Sparkles size={11} /></i>
                      {deck.find((d) => d.id === c.id)?.name}
                      <small>{c.reversed ? '逆' : '正'}</small>
                    </span>
                  ))}
                </span>
                <span className="page-link">
                  翻开这一页
                  <ArrowUpRight size={14} aria-hidden="true" />
                </span>
              </button>
              <div className="tarot-note-foot">
                <span>{spreads[r.spread].name}</span>
                {confirm === r.id ? (
                  <span className="tarot-delete" role="group" aria-label="确认删除这篇手记">
                    删除后同步至其他设备
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        remove(r.id);
                        setConfirm('');
                      }}
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="取消删除"
                      onClick={() => setConfirm('')}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`删除手记：${r.question}`}
                    onClick={() => setConfirm(r.id)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
