import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Fish,
  HeartPulse,
  LoaderCircle,
  MessageCircle,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Waves,
} from 'lucide-react';
import { api } from './data';
import type { Settings } from './types';
import { useBackLayer } from './back-navigation';
import { lockBodyScroll } from './scroll-lock';
import './yushe.css';
import './YushePage.css';

type Connection = {
  configured: boolean;
  mode: 'bridge' | 'demo' | null;
  state: string;
  enabled: boolean;
  label: string;
  endpoint?: string;
  lastError?: string | null;
  lastCheckedAt?: string | null;
  capabilities: string[];
};
type ChatMessage = { role: 'user' | 'yushe'; text: string };
type ConnectionAction = 'clear' | 'pause' | 'resume';

const connectionActions = {
  clear: {
    title: '清除当前账号的鱼社桥接配置？',
    description: 'qq-yushe 运行目录中的数据会保留。',
    label: '清除配置',
  },
  pause: {
    title: '暂停当前账号的 QQ 与鱼社互通？',
    description: '暂停期间，QQ 与鱼社之间的消息将停止同步。',
    label: '暂停互通',
  },
  resume: {
    title: '恢复当前账号的 QQ 与鱼社互通？',
    description: 'QQ 与鱼社将继续同步此账号的消息。',
    label: '恢复互通',
  },
};

function ConnectionConfirmation({ action, opener, onCancel, onConfirm }: {
  action: ConnectionAction;
  opener: HTMLButtonElement;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const { title, description, label } = connectionActions[action];
  useBackLayer(true, onCancel, 100);
  useLayoutEffect(() => {
    const node = dialog.current;
    const unlock = lockBodyScroll();
    node?.showModal();
    cancel.current?.focus({ preventScroll: true });
    return () => {
      node?.close();
      unlock();
      if (opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  return (
    <dialog
      ref={dialog}
      className="yushe-confirm surface"
      aria-modal="true"
      aria-labelledby="yushe-confirm-title"
      aria-describedby="yushe-confirm-description"
      data-no-panel-swipe
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id="yushe-confirm-title">{title}</h2>
      <p id="yushe-confirm-description">{description}</p>
      <div className="action-row">
        <button type="button" ref={cancel} className="secondary" onClick={onCancel}>取消</button>
        <button type="button" className="primary" onClick={onConfirm}>{label}</button>
      </div>
    </dialog>
  );
}

const capabilityLabels: Record<string, string> = {
  memory: '共享记忆',
  chat: '鱼社对话',
  qq: 'QQ 私聊',
  'qq-preview': 'QQ 预览',
  bili: 'B站动作',
  'bili-preview': 'B站预览',
  image: '生图服务',
  'image-preview': '生图预览',
};

const demoConnection: Connection = {
  configured: true,
  mode: 'demo',
  state: 'connected',
  enabled: true,
  label: '鱼社演示',
  capabilities: ['memory', 'chat', 'qq-preview', 'bili-preview', 'image-preview'],
};

export function YushePage({ settings }: { settings: Settings }) {
  const demoMode = useMemo(() => new URLSearchParams(location.search).get('demo') === 'yushe', []);
  const [loading, setLoading] = useState(!demoMode);
  const [loadError, setLoadError] = useState('');
  const [readAttempt, setReadAttempt] = useState(0);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [mode, setMode] = useState<'bridge' | 'demo'>('demo');
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:7790');
  const [token, setToken] = useState('');
  const [label, setLabel] = useState('鱼社');
  const [query, setQuery] = useState('');
  const [memory, setMemory] = useState<string[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [diagnostics, setDiagnostics] = useState<unknown>(null);
  const [confirmation, setConfirmation] = useState<{ action: ConnectionAction; opener: HTMLButtonElement } | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const focusSaveOnClear = useRef(false);
  const connectionState = loading ? '正在读取' : loadError ? '读取失败' : connection?.state === 'connected' ? '在线' : connection?.configured ? '待检查' : '未接入';
  const statusTone = connection?.state === 'connected' ? 'is-online' : connection?.configured ? 'is-warning' : '';
  const capabilityItems = connection?.capabilities.filter((capability) => capability !== 'pet') || [];

  useLayoutEffect(() => {
    if (!connection?.configured && focusSaveOnClear.current) {
      focusSaveOnClear.current = false;
      saveButton.current?.focus({ preventScroll: true });
    }
  }, [connection?.configured]);

  useEffect(() => {
    if (demoMode) return;
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    async function readConnection() {
      try {
        const result = await api<{ connection: Connection }>(settings, '/yushe', undefined, 'GET', false, { signal: controller.signal, fresh: true });
        if (controller.signal.aborted) return;
        setConnection(result.connection);
        if (result.connection.mode) setMode(result.connection.mode);
        if (result.connection.endpoint) setEndpoint(result.connection.endpoint);
        setLabel(result.connection.label || '鱼社');
      } catch (cause) {
        if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : '读取鱼社配置失败。');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void readConnection();
    return () => controller.abort();
  }, [demoMode, settings.sessionToken, settings.url, readAttempt]);
  useEffect(() => {
    if (demoMode) {
      setConnection(demoConnection);
      setMode('demo');
      setLabel(demoConnection.label);
      setError('');
    }
  }, [demoMode]);

  async function save() {
    setBusy('save'); setError(''); setNotice('');
    if (demoMode) {
      setConnection({ ...demoConnection, label: label || demoConnection.label });
      setNotice('已更新鱼社演示配置，未连接任何外部账号。');
      setBusy('');
      return;
    }
    try {
      const result = await api<{ connection: Connection }>(settings, '/yushe', { mode, endpoint: mode === 'demo' ? '' : endpoint, bridgeToken: token, label }, 'PUT');
      setConnection(result.connection);
      setToken('');
      setLoadError('');
      setNotice(mode === 'demo' ? '已启用鱼社演示数据。' : '鱼社账号配置已按当前账号加密保存。');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  async function health() {
    setBusy('health'); setError('');
    if (demoMode) {
      setConnection(demoConnection);
      setNotice('演示桥接状态正常。');
      setBusy('');
      return;
    }
    try {
      const result = await api<{ connection: Connection; health: unknown }>(settings, '/yushe/health', {}, 'POST');
      setConnection(result.connection);
      setNotice(result.connection.state === 'connected' ? '鱼社桥接已连通。' : '鱼社状态已更新。');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  async function clearConnection(opener: HTMLButtonElement) {
    setBusy('clear'); setError(''); setNotice('');
    try {
      if (!demoMode) await api(settings, '/yushe', undefined, 'DELETE');
      focusSaveOnClear.current = demoMode || document.activeElement === opener;
      setConnection(null);
      setToken('');
      setNotice(demoMode ? '演示配置已清除。' : '当前账号的鱼社配置已清除。');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  async function readMemory() {
    setBusy('memory'); setError('');
    if (demoMode) {
      setMemory(['## 主人\n当前账号已接入 Astral Hub。', '## 约定\n阿鲨负责对外回复，大肥鱼负责陪伴。', '## 最近\nQQ 和鱼社共用脱敏摘要。'].filter((line) => !query.trim() || line.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
      setBusy('');
      return;
    }
    try {
      const result = await api<{ items?: string[] }>(settings, `/yushe/memory${query.trim() ? `?query=${encodeURIComponent(query.trim())}` : ''}`);
      setMemory(result.items || []);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  async function inspectDiagnostics() {
    setBusy('diagnostics'); setError('');
    try {
      setDiagnostics(demoMode
        ? { source: 'demo', relay: { enabled: true, configured: true }, imageQuota: { count: 2, limit: 10, remaining: 8 } }
        : await api<unknown>(settings, '/yushe/diagnostics'));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  async function toggleSync(action: 'pause' | 'resume') {
    setBusy('sync'); setError(''); setNotice('');
    if (demoMode) {
      setConnection((current) => current ? { ...current, enabled: action === 'resume' } : current);
      setNotice(action === 'pause' ? '演示互通已暂停。' : '演示互通已恢复。');
      setBusy('');
      return;
    }
    try {
      await api(settings, '/yushe/sync', { action, confirm: true }, 'POST');
      setConnection((current) => current ? { ...current, enabled: action === 'resume' } : current);
      setNotice(action === 'pause' ? '鱼社互通已暂停。' : '鱼社互通已恢复。');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  async function sendChat(confirm = false) {
    const text = chatInput.trim();
    if (!text || busy) return;
    setChatInput(''); setChat((items) => [...items, { role: 'user', text }]); setBusy('chat'); setError('');
    if (demoMode) {
      setChat((items) => [...items, { role: 'yushe', text: confirm ? '大肥鱼收到确认啦，这是演示执行结果。' : '大肥鱼收到啦，这是鱼社演示回复。' }]);
      setBusy('');
      return;
    }
    try {
      const result = await api<{ reply?: string; requiresConfirmation?: boolean; preview?: string }>(settings, '/yushe/chat', { text, confirm }, 'POST');
      setChat((items) => [...items, { role: 'yushe', text: result.requiresConfirmation ? `这条请求可能触达外部账号。请点击“确认执行”后再发送：${result.preview || text}` : (result.reply || '鱼社已收到。') }]);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }

  return (
    <section className="yushe-page" aria-label="鱼社完整接入">
      <div className="yushe-hero">
        <div className="yushe-hero-icon"><Fish size={30} /></div>
        <div>
          <span className="eyebrow">QQ · 鱼社 · 大肥鱼</span>
          <h1>鱼社管家</h1>
          <p>把 QQ 私聊、B站动作、共享记忆和生图接入当前账号。阿鲨负责对外回复，大肥鱼负责陪伴。</p>
        </div>
        <div className={`yushe-online ${statusTone}`} role="status"><span />{connectionState}</div>
      </div>

      <section className="surface yushe-connection-card" aria-busy={loading}>
        <div className="section-title"><ShieldCheck size={20} /><h2>账号接入</h2><span className="tag">桥接令牌按账号加密</span></div>
        <p className="field-help">桥接令牌只在提交时写入当前账号的服务器加密字段，页面不会回显。QQ、B站和生图原始凭证继续留在绑定的 qq-yushe 运行目录，不会复制到 Astral Hub。演示模式使用合成状态，不会连接外部账号。</p>
        {loadError && <div className="yushe-read-error">
          <p role="alert">{loadError}</p>
          <button className="secondary" type="button" disabled={!!busy} onClick={() => setReadAttempt((attempt) => attempt + 1)}>重新读取</button>
        </div>}
        <fieldset className="yushe-connection-fields" disabled={loading}>
          <div className="yushe-mode-options" role="group" aria-label="鱼社模式">
            <button type="button" className={mode === 'demo' ? 'active' : ''} aria-pressed={mode === 'demo'} onClick={() => setMode('demo')}><Sparkles size={16} /><span><b>演示数据</b><small>完整界面与流程，不触达外部账号</small></span></button>
            <button type="button" className={mode === 'bridge' ? 'active' : ''} aria-pressed={mode === 'bridge'} onClick={() => setMode('bridge')}><Waves size={16} /><span><b>本地桥接</b><small>连接 qq-yushe 的受认证控制接口</small></span></button>
          </div>
          <label className="field-label" htmlFor="yushe-label">显示名称</label>
          <input id="yushe-label" className="standard-input" value={label} maxLength={80} onChange={(event) => setLabel(event.target.value)} />
          {mode === 'bridge' && <>
            <label className="field-label" htmlFor="yushe-endpoint">桥接地址</label>
            <input id="yushe-endpoint" className="standard-input" value={endpoint} onChange={(event) => setEndpoint(event.target.value)} placeholder="http://127.0.0.1:7790" />
            <label className="field-label" htmlFor="yushe-token">桥接令牌</label>
            <input id="yushe-token" className="standard-input" type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder={connection?.configured ? '已保存，留空保持不变' : '只在服务器加密保存'} autoComplete="new-password" />
          </>}
          <div className="action-row">
            <button ref={saveButton} className="primary" onClick={() => !busy && void save()} aria-disabled={!!busy}>{busy === 'save' ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}保存接入</button>
            <button className="secondary" onClick={() => void health()} disabled={!connection?.configured || !!busy}>{busy === 'health' ? <LoaderCircle className="spin" size={16} /> : <HeartPulse size={16} />}检查状态</button>
            <button className="secondary" onClick={(event) => !busy && setConfirmation({ action: connection?.enabled ? 'pause' : 'resume', opener: event.currentTarget })} disabled={!connection?.configured} aria-disabled={!!busy}>
              {connection?.enabled ? <Pause size={16} /> : <Play size={16} />}{connection?.enabled ? '暂停互通' : '恢复互通'}
            </button>
            {connection?.configured && (
              <button className="text-link" onClick={(event) => !busy && setConfirmation({ action: 'clear', opener: event.currentTarget })} aria-disabled={!!busy}>清除当前账号配置</button>
            )}
          </div>
        </fieldset>
        {connection?.lastError && <div className="error" role="alert">{connection.lastError}</div>}
      </section>

      <section className="yushe-capability-grid" aria-label="鱼社能力">
        {capabilityItems.map((capability) => <div className="yushe-capability" key={capability}><Activity size={17} /><span>{capabilityLabels[capability] || capability}</span><small>{connection?.mode === 'demo' ? '演示' : '已授权'}</small></div>)}
        {!capabilityItems.length && !loading && !loadError && <div className="yushe-empty">保存接入后，这里会显示鱼社能力。</div>}
      </section>

      <section className="surface yushe-tools-card">
        <div className="section-title"><MessageCircle size={20} /><h2>鱼社控制台</h2><span className="tag">只返回当前账号数据</span></div>
        <div className="yushe-tool-row"><div><b>共享记忆</b><small>读取脱敏摘要或搜索关键词</small></div><div className="yushe-tool-actions"><input className="standard-input" aria-label="共享记忆关键词" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="关键词，可留空" /><button className="secondary" onClick={() => void readMemory()} disabled={!connection?.configured || !!busy}>{busy === 'memory' ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}读取</button></div></div>
        {!!memory.length && <div className="yushe-memory-list">{memory.map((line, index) => <p key={`${index}-${line}`}>{line}</p>)}</div>}
        <div className="yushe-tool-row"><div><b>桥接诊断</b><small>去重、镜像、队列与生图配额</small></div><div className="yushe-tool-actions"><button className="secondary" onClick={() => void inspectDiagnostics()} disabled={!connection?.configured || !!busy}>查看诊断</button></div></div>
        {Boolean(diagnostics) && <pre className="yushe-json">{JSON.stringify({ diagnostics }, null, 2)}</pre>}
        <div className="yushe-chat-log" aria-live="polite">{chat.map((message, index) => <div key={`${message.role}-${index}`} className={`yushe-chat-message ${message.role}`}><b>{message.role === 'yushe' ? '鱼社' : '我'}</b><span>{message.text}</span></div>)}</div>
        <div className="yushe-chat-compose"><textarea aria-label="鱼社对话" value={chatInput} onChange={(event) => setChatInput(event.target.value)} rows={2} maxLength={4000} placeholder="和鱼社说点什么，例如：帮我看看最近的 B 站动作记录" /><div><button className="secondary" onClick={() => void sendChat(false)} disabled={!chatInput.trim() || !!busy}><Send size={15} />发送对话</button><button className="primary" onClick={() => void sendChat(true)} disabled={!chatInput.trim() || !!busy}><ShieldCheck size={15} />确认执行</button></div></div>
        {error && <div className="error" role="alert">{error}</div>}
        {notice && <div className="info-banner" role="status"><Check size={17} aria-hidden="true" />{notice}</div>}
      </section>

      {confirmation && (
        <ConnectionConfirmation
          action={confirmation.action}
          opener={confirmation.opener}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            setConfirmation(null);
            if (!connection?.configured || busy) return;
            if (confirmation.action === 'clear') void clearConnection(confirmation.opener);
            else void toggleSync(confirmation.action);
          }}
        />
      )}
    </section>
  );
}
