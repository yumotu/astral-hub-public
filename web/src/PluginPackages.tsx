import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RefObject } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  CircleArrowUp,
  CircleCheck,
  Clock,
  ExternalLink,
  File,
  Info,
  Package,
  Pause,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Slash,
  Unplug,
  Upload,
} from 'lucide-react';
import type { Appearance } from './Theme';
import { api } from './data';
import { useBackLayer } from './back-navigation';
import { lockBodyScroll } from './scroll-lock';
import type { Settings, User } from './types';
import { createPluginUIHost } from '../../shared/plugin-ui-protocol.mjs';
import './plugin-packages.css';

type PackageFunction = {
  id: string;
  name: string;
  description: string;
  expose: string[];
  confirmation: string;
  timeoutSeconds: number;
  input: unknown;
};

type Runtime = {
  state: string;
  pid: number | null;
  activeCalls: number;
  error: string | null;
  log: { at: number; level: string; message: string }[];
};

export type PackageView = {
  id: string;
  name: string;
  version: string;
  description: string;
  author: { name: string; url?: string };
  enabled: boolean;
  state: string;
  revision: number;
  ui: { entry: string; title: string } | null;
  functions: PackageFunction[];
  // Only the account that manages packages receives what follows.
  error?: string;
  importedAt?: number;
  sha256?: string;
  importedBy?: string;
  runtime?: Runtime;
};

type ImportPreview = {
  importId: string;
  expiresAt: number;
  upgrade: { from: string; enabled: boolean } | null;
  package: {
    id: string;
    name: string;
    version: string;
    description: string;
    author: { name: string; url?: string };
    license?: string;
    engines?: { astral: string };
  };
  sha256: string;
  size: number;
  files: { path: string; size: number }[];
  permissions: {
    key: string;
    label: string;
    risk: string;
    detail: string;
    functions?: { name: string; known: boolean; description: string; confirmation: boolean }[];
    hosts?: string[];
  }[];
  functions: PackageFunction[];
  ui: { entry: string; title: string } | null;
  warnings: string[];
};

// A line in the list that tells how an action ended.
export type PackageNotice = {
  tone: 'success' | 'error' | 'warning' | 'info';
  title?: string;
  text: string;
  refresh?: boolean;
};

type Session = { path: string; entry: string; title: string; expiresAt: number; nonce: string };
type Fault =
  | 'missing'
  | 'unavailable'
  | 'expired'
  | 'left'
  | 'upgraded'
  | 'disabled'
  | 'reenabled'
  | 'uninstalled'
  | 'integrity';
type FaultContext = { name: string; version: string; nextVersion?: string };

const faults: Record<
  Fault,
  {
    icon: typeof Clock;
    tone?: 'info';
    title: (ctx: FaultContext) => string;
    text: (ctx: FaultContext) => string;
    retry: boolean;
  }
> = {
  missing: {
    icon: Slash,
    title: ({ name }) => `「${name}」已被停用或卸载`,
    text: () => '管理员重新启用或导入后，才能继续打开这个页面。',
    retry: false,
  },
  unavailable: {
    icon: Unplug,
    title: () => '插件页面没有打开',
    text: () => '请检查网络连接，然后重新打开。',
    retry: true,
  },
  expired: {
    icon: Clock,
    title: () => '页面访问已失效',
    text: () => '每次打开插件页面都需要一张短时有效的访问凭证。重新打开即可继续。',
    retry: true,
  },
  left: {
    icon: ExternalLink,
    title: () => '插件页面离开了托管地址',
    text: () => '插件页面跳转到了其他地址，星屿已经停止替它运行功能。重新打开即可恢复。',
    retry: true,
  },
  upgraded: {
    icon: CircleArrowUp,
    tone: 'info',
    title: () => '插件已更新',
    text: ({ name, version, nextVersion }) =>
      `「${name}」已更新到 ${nextVersion ?? ''}。这个页面还是 ${version} 的版本，重新打开后才能使用新版本。页面里还没处理的内容不会保留。`,
    retry: true,
  },
  disabled: {
    icon: Pause,
    title: () => '插件已停用',
    text: ({ name }) => `「${name}」已被管理员停用，重新启用后才能继续使用。`,
    retry: false,
  },
  reenabled: {
    icon: RotateCw,
    tone: 'info',
    title: () => '插件已重新启用',
    text: ({ name }) => `「${name}」被停用后又重新启用。重新打开后可以继续使用。`,
    retry: true,
  },
  uninstalled: {
    icon: Slash,
    title: () => '插件已卸载',
    text: ({ name }) => `「${name}」已被管理员卸载，不能再使用。`,
    retry: false,
  },
  integrity: {
    icon: ShieldAlert,
    title: () => '插件已停止使用',
    text: () => '插件包的文件校验没有通过，已停止使用。请让管理员重新导入。',
    retry: false,
  },
};

function detectPackageChange(
  baseline: PackageView,
  found: PackageView | undefined,
  admin: boolean,
): Fault | null {
  if (!found) return admin ? 'uninstalled' : 'missing';
  if (!found.enabled) return 'disabled';
  if (found.state === 'integrity') return 'integrity';
  if (usable(found)) {
    if (found.version !== baseline.version) return 'upgraded';
    if (found.revision !== baseline.revision || found.importedAt !== baseline.importedAt)
      return 'reenabled';
  }
  return null;
}

const usable = (pkg: PackageView) => pkg.enabled && pkg.state === 'ok';
const pageFunctions = (pkg: PackageView) =>
  pkg.functions.filter((fn) => fn.expose.includes('page') && fn.confirmation === 'none');
const hasAssistant = (pkg: PackageView) => pkg.functions.some((fn) => fn.expose.includes('assistant'));

const when = (at: number | undefined) =>
  at === undefined
    ? '—'
    : new Date(at).toLocaleString('zh-CN', {
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
const clock = (at: number) =>
  new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const bytes = (size: number) => (size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KiB`);

function runtimeText(runtime: Runtime | undefined) {
  if (runtime?.error) return `出错：${runtime.error}`;
  if (runtime?.state === 'ready')
    return runtime.activeCalls ? `运行中，正在处理 ${runtime.activeCalls} 个调用` : '运行中';
  return ({ starting: '正在启动', stopping: '正在停止' } as Record<string, string>)[runtime?.state ?? ''] ?? '未运行，第一次使用时启动';
}

// The reason is the server's own wording. The heading says what to do next.
function refused(error: Error & { status?: number }) {
  // A preview waits on the server until it is confirmed, given up or expired.
  if (/预览已过期|导入不存在/.test(error.message)) return { title: '预览已过期', message: error.message };
  const headings: Record<number, string> = { 403: '没有权限', 429: '操作太频繁' };
  return {
    title:
      headings[error.status ?? 0] ??
      (error.status && error.status < 500 ? '这个插件包不能导入' : '上传没有完成'),
    message: error.message,
  };
}

function NoticeBox({
  tone,
  title,
  text,
  action,
  onAction,
}: {
  tone: PackageNotice['tone'];
  title?: string;
  text: string;
  action?: string;
  onAction?: () => void;
}) {
  const Icon = tone === 'success' ? CircleCheck : tone === 'info' ? Info : AlertTriangle;
  return (
    <div className={`plugin-packages-notice is-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={16} />
      <span className="plugin-packages-notice-text">
        {title && <b>{title}</b>}
        {title ? <span className="plugin-packages-notice-detail">{text}</span> : text}
      </span>
      {action && (
        <button type="button" className="plugin-packages-notice-action" onClick={onAction}>
          {action}
        </button>
      )}
    </div>
  );
}

function PackageDetails({ pkg, user }: { pkg: PackageView; user?: User }) {
  // Only what went wrong is worth an administrator's attention.
  const log = (pkg.runtime?.log ?? []).filter((line) => line.level === 'error' || line.level === 'warn');
  const tone = pkg.runtime?.error ? ' is-warning' : pkg.runtime?.state === 'ready' ? ' is-success' : '';
  const importer =
    user && pkg.importedBy === user.id
      ? user.displayName || user.username
      : (pkg.importedBy ?? '—');
  return (
    <div className="plugin-packages-details" id={`plugin-package-details-${pkg.id}`}>
      <dl className="plugin-packages-facts">
        <div>
          <dt>导入时间</dt>
          <dd>{when(pkg.importedAt)}</dd>
        </div>
        <div>
          <dt>导入人</dt>
          <dd>{importer}</dd>
        </div>
        <div>
          <dt>校验值</dt>
          <dd>
            <code title={pkg.sha256}>{pkg.sha256?.slice(0, 12) ?? '—'}</code>
          </dd>
        </div>
        <div>
          <dt>运行状态</dt>
          <dd className={`plugin-packages-fact-state${tone}`}>{runtimeText(pkg.runtime)}</dd>
        </div>
      </dl>
      {log.length > 0 && (
        <div className="plugin-packages-log">
          <h4>最近的记录</h4>
          <ul>
            {log.slice(-4).map((line, index) => (
              // The server gives log lines no identifier.
              <li key={index}>
                <span className={`plugin-packages-log-level is-${line.level}`}>
                  {line.level === 'error' ? '错误' : '提醒'}
                </span>
                <time>{clock(line.at)}</time>
                <span>{line.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// The uninstall confirmation: focus moves in, Escape and the backdrop close
// it, Tab stays inside, and focus returns to the button that opened it.
function UninstallDialog({
  pkg,
  settings,
  fallbackFocus,
  onCancel,
  onRemoved,
  onConflict,
}: {
  pkg: PackageView;
  settings: Settings;
  fallbackFocus: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onRemoved: (pkg: PackageView) => void;
  onConflict: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const content = useRef<HTMLElement>(null);
  useBackLayer(true, onCancel, 100);

  useEffect(() => {
    const origin = document.activeElement as HTMLElement | null;
    // The safe choice first, so confirming needs a deliberate move.
    content.current?.querySelector<HTMLElement>('button')?.focus();
    const unlock = lockBodyScroll();
    return () => {
      unlock();
      if (origin?.isConnected) origin.focus();
      else fallbackFocus.current?.focus();
    };
  }, [fallbackFocus]);

  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      await api(
        settings,
        `/plugin-packages/${encodeURIComponent(pkg.id)}`,
        { revision: pkg.revision },
        'DELETE',
      );
      onRemoved(pkg);
    } catch (error) {
      const failure = error as Error & { status?: number };
      // The package changed since the list was read: the dialog shows outdated information.
      if (failure.status === 409) onConflict(failure.message);
      else setError(failure.message);
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="pi-management-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
        if (event.key === 'Tab') {
          const elements = [
            ...content.current!.querySelectorAll<HTMLElement>('button:not(:disabled)'),
          ];
          const first = elements[0];
          const last = elements.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}
    >
      <section
        ref={content}
        className="surface pi-management-dialog plugin-packages-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="plugin-uninstall-title"
        aria-describedby="plugin-uninstall-text"
      >
        <h2 id="plugin-uninstall-title">卸载「{pkg.name}」？</h2>
        <p id="plugin-uninstall-text">卸载后：</p>
        <ul className="plugin-packages-dialog-list">
          <li>助手不再提供它的功能。</li>
          <li>它为每个账号保存的数据会被删除。</li>
          <li>需要重新导入才能恢复。</li>
        </ul>
        {error && (
          <p className="plugin-packages-dialog-error" role="alert">
            {error}
          </p>
        )}
        <div className="action-row">
          <button type="button" className="secondary" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="pi-delete-confirm" disabled={busy} onClick={() => void remove()}>
            {busy ? '正在卸载…' : '确认卸载'}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}

export function PluginPackages({
  settings,
  user,
  notice,
  onNotice,
  onImport,
  onOpen,
}: {
  settings: Settings;
  // The signed-in account. Only its owner manages packages.
  user?: User;
  notice: PackageNotice | null;
  onNotice: (notice: PackageNotice | null) => void;
  onImport: () => void;
  onOpen: (pkg: PackageView) => void;
}) {
  const [packages, setPackages] = useState<PackageView[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [details, setDetails] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [removing, setRemoving] = useState<PackageView | null>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const admin = user?.role === 'owner';

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const result = await api<{ packages: PackageView[] }>(
          settings,
          '/plugin-packages',
          undefined,
          'GET',
          false,
          { fresh: true },
        );
        if (!alive) return;
        setPackages(result.packages);
        setStatus('ready');
      } catch (error) {
        // A member sees the page as it was without the list: an older server, a
        // device token login or no connection all leave the page as it was. An
        // administrator keeps the last list and is told that it could not be read again.
        if (!alive) return;
        if (!admin) setPackages([]);
        setFailure((error as Error).message);
        setStatus('failed');
      }
    };
    void load();
    const reload = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', reload);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', reload);
    };
  }, [settings, admin, attempt]);

  // Back from the import flow, which replaced this list: focus the control that started it.
  useEffect(() => {
    if (notice) importButton.current?.focus();
  }, []);

  if (!admin && !packages.length) return null;

  const refresh = () => {
    onNotice(null);
    setAttempt((value) => value + 1);
  };

  const toggle = async (pkg: PackageView) => {
    setBusy(pkg.id);
    onNotice(null);
    try {
      const result = await api<{ package: PackageView }>(
        settings,
        `/plugin-packages/${encodeURIComponent(pkg.id)}`,
        { enabled: !pkg.enabled, revision: pkg.revision },
        'PATCH',
      );
      setPackages((list) => list.map((item) => (item.id === pkg.id ? result.package : item)));
      onNotice({ tone: 'success', text: `已${pkg.enabled ? '停用' : '启用'}「${pkg.name}」。` });
      setAttempt((value) => value + 1);
    } catch (error) {
      // The package changed since the list was read, so the list has to be read again.
      const failure = error as Error & { status?: number };
      onNotice({ tone: 'error', text: failure.message, refresh: failure.status === 409 });
    } finally {
      setBusy('');
    }
  };

  const banner =
    status === 'failed'
      ? { tone: 'error' as const, title: '插件包列表没有读取成功。', text: failure, refresh: true }
      : notice;
  const empty = status === 'ready' && !packages.length;

  return (
    <section className="plugin-packages" aria-labelledby="plugin-packages-title">
      <div className="plugin-packages-head">
        <div className="plugin-packages-title">
          <h2 id="plugin-packages-title">插件包</h2>
          {status === 'ready' && (
            <span className="plugin-packages-count">
              {packages.length ? `已导入 ${packages.length} 个` : '尚未导入'}
            </span>
          )}
        </div>
        {admin && (
          <button
            ref={importButton}
            type="button"
            className="plugin-packages-button is-primary"
            onClick={onImport}
          >
            导入插件包
          </button>
        )}
      </div>
      {admin && banner && (
        <NoticeBox
          tone={banner.tone}
          title={banner.title}
          text={banner.text}
          action={banner.refresh ? '刷新' : undefined}
          onAction={refresh}
        />
      )}
      {empty ? (
        // Members never reach this: for them an empty section is not shown at all.
        <div className="plugin-packages-empty">
          <span className="plugin-packages-empty-icon">
            <Package size={22} />
          </span>
          <h3>还没有导入插件包</h3>
          <p>插件包由管理员导入，导入后会出现在这里。带页面的插件可以直接打开使用，其他插件在助手里调用。</p>
        </div>
      ) : (
        packages.length > 0 && (
          <div className="plugin-packages-grid">
            {packages.map((pkg) => {
              const available = usable(pkg);
              const stopped = pkg.state === 'integrity';
              const capability = (
                <>
                  {pkg.ui && <span className="plugin-packages-tag">有页面</span>}
                  {hasAssistant(pkg) && <span className="plugin-packages-tag">可在助手中使用</span>}
                </>
              );
              const tags = admin
                ? stopped
                  ? <span className="plugin-packages-tag is-warning">已停止使用</span>
                  : pkg.enabled
                    ? capability
                    : <span className="plugin-packages-tag is-off">已停用</span>
                : available
                  ? capability
                  : <span className="plugin-packages-tag is-off">{pkg.enabled ? '已停止使用' : '已停用'}</span>;
              // The server refuses to enable a package whose files failed verification.
              const locked = stopped && !pkg.enabled;
              return (
                <article
                  className={`plugin-packages-card${available ? '' : ' is-disabled'}`}
                  key={pkg.id}
                  data-package={pkg.id}
                >
                  <div className="plugin-packages-card-head">
                    <span className="plugin-packages-icon">
                      <Package size={20} />
                    </span>
                    <div className="plugin-packages-id">
                      <h3>{pkg.name}</h3>
                      <p>
                        {pkg.version} · {pkg.author.name}
                      </p>
                    </div>
                  </div>
                  <p className="plugin-packages-desc">{pkg.description}</p>
                  <div className="plugin-packages-tags">
                    {tags}
                    {admin && pkg.runtime?.error && (
                      <span className="plugin-packages-tag is-warning">运行出错</span>
                    )}
                  </div>
                  {admin && stopped && pkg.error && (
                    <p className="plugin-packages-problem">
                      <AlertTriangle size={14} />
                      <span>{pkg.error}</span>
                    </p>
                  )}
                  {available && pkg.ui && (
                    <div className="plugin-packages-actions">
                      <button
                        type="button"
                        className="plugin-packages-button is-primary"
                        onClick={() => onOpen(pkg)}
                      >
                        打开页面
                      </button>
                    </div>
                  )}
                  {admin && (
                    <div className="plugin-packages-manage">
                      <button
                        type="button"
                        className="plugin-packages-text-action"
                        aria-expanded={details === pkg.id}
                        aria-controls={`plugin-package-details-${pkg.id}`}
                        onClick={() => setDetails(details === pkg.id ? null : pkg.id)}
                      >
                        详情
                      </button>
                      <button
                        type="button"
                        className="plugin-packages-text-action"
                        disabled={busy === pkg.id || locked}
                        title={locked ? '包文件校验没有通过，不能启用。请重新导入这个插件。' : undefined}
                        onClick={() => void toggle(pkg)}
                      >
                        {pkg.enabled ? '停用' : '启用'}
                      </button>
                      <button
                        type="button"
                        className="plugin-packages-text-action is-danger"
                        onClick={() => setRemoving(pkg)}
                      >
                        卸载
                      </button>
                    </div>
                  )}
                  {admin && details === pkg.id && <PackageDetails pkg={pkg} user={user} />}
                </article>
              );
            })}
          </div>
        )
      )}
      <p className="plugin-packages-note">原有的内置功能卡片继续显示在下方。</p>
      {removing && (
        <UninstallDialog
          pkg={removing}
          settings={settings}
          fallbackFocus={importButton}
          onCancel={() => setRemoving(null)}
          onConflict={(message) => {
            setRemoving(null);
            onNotice({ tone: 'error', text: message, refresh: true });
            setAttempt((value) => value + 1);
          }}
          onRemoved={(pkg) => {
            setRemoving(null);
            setPackages((list) => list.filter((item) => item.id !== pkg.id));
            onNotice({ tone: 'success', text: `已卸载「${pkg.name}」。` });
            setAttempt((value) => value + 1);
          }}
        />
      )}
    </section>
  );
}

// Uploading a package and confirming what it may do. Nothing is registered
// until the confirmation at the end.
export function PluginPackageImport({
  settings,
  onClose,
}: {
  settings: Settings;
  onClose: (notice: PackageNotice | null) => void;
}) {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [refusal, setRefusal] = useState<{ title: string; message: string } | null>(null);
  const [fileNotice, setFileNotice] = useState('');
  const [uploading, setUploading] = useState('');
  const [over, setOver] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [unknown, setUnknown] = useState('');
  // The import waiting on the server for its confirmation.
  const staged = useRef<string | null>(null);
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  const back = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const giveUp = () => {
    const id = staged.current;
    staged.current = null;
    if (!id) return;
    void api(latestSettings.current, `/plugin-packages/imports/${id}`, {}, 'DELETE').catch(() => {});
  };

  useEffect(() => {
    // Leaving by another way, such as another page, gives up the import as well.
    return () => giveUp();
  }, []);

  const leave = (notice: PackageNotice | null = null) => {
    giveUp();
    onClose(notice);
  };
  useBackLayer(true, () => leave(), 40);

  const inPreview = preview !== null;
  useEffect(() => {
    back.current?.focus();
  }, [inPreview]);

  const choose = async (file: File) => {
    setRefusal(null);
    setFileNotice('');
    if (!file.name.toLowerCase().endsWith('.astral-plugin')) {
      setFileNotice('请选择扩展名是 .astral-plugin 的文件。');
      return;
    }
    // The same limit as on the server, so an oversized file is not uploaded.
    if (file.size > 1024 * 1024) {
      setRefusal({ title: '这个插件包不能导入', message: '插件包压缩后不能超过 1 MiB。' });
      return;
    }
    setUploading(`正在上传「${file.name}」…`);
    try {
      const data = await base64(file);
      const result = await api<ImportPreview>(latestSettings.current, '/plugin-packages/imports', {
        name: file.name.slice(0, 120),
        data,
      });
      staged.current = result.importId;
      setPreview(result);
    } catch (error) {
      setRefusal(refused(error as Error & { status?: number }));
    } finally {
      setUploading('');
    }
  };

  const confirmImport = async () => {
    if (!preview) return;
    setConfirming(true);
    setUnknown('');
    try {
      const result = await api<{ package: PackageView }>(
        latestSettings.current,
        `/plugin-packages/imports/${preview.importId}/confirm`,
        {},
      );
      // The server removed the waiting import with the registration.
      staged.current = null;
      leave(
        preview.upgrade
          ? { tone: 'success', text: `「${result.package.name}」已更新到 ${result.package.version}。` }
          : { tone: 'success', text: `已导入「${result.package.name}」${result.package.version}。` },
      );
    } catch (error) {
      const failure = error as Error & { status?: number };
      if (!failure.status) {
        // The outcome is unknown. Confirming again is safe: the server checks
        // the version another time and refuses a second registration.
        setUnknown(`${failure.message}可以再试一次，或者放弃这次导入。`);
        return;
      }
      // The server dropped this import, so the package has to be uploaded again.
      staged.current = null;
      setPreview(null);
      setRefusal(refused(failure));
    } finally {
      setConfirming(false);
    }
  };

  const riskName: Record<string, string> = { low: '低', medium: '中', high: '高' };
  const info = preview?.package;
  const total = preview?.files.reduce((sum, file) => sum + file.size, 0) ?? 0;

  return (
    <div className="plugin-packages-flow">
      <header className="plugin-page-header">
        <button ref={back} type="button" className="plugin-page-back" onClick={() => leave()}>
          <ArrowLeft size={16} />
          <span>插件</span>
        </button>
        <div className="plugin-page-title">
          <h1>{preview ? '确认导入插件包' : '导入插件包'}</h1>
          <p>
            {preview
              ? '确认前请核对：插件包里有什么，以及它可以做什么。'
              : '上传后先显示插件包的内容和它可以做的事，确认后才会导入。'}
          </p>
        </div>
      </header>
      <div className="plugin-packages-flow-body">
        <div className="plugin-packages-column">
          {!preview && (
            <>
              {refusal && (
                <NoticeBox
                  tone="error"
                  title={refusal.title}
                  text={refusal.message}
                  action="重新选择"
                  onAction={() => {
                    setRefusal(null);
                    input.current?.click();
                  }}
                />
              )}
              {fileNotice && <NoticeBox tone="info" text={fileNotice} />}
              <label
                className={`plugin-packages-dropzone${over ? ' is-over' : ''}`}
                onDragEnter={(event) => {
                  event.preventDefault();
                  setOver(true);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  setOver(true);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setOver(false);
                  const file = event.dataTransfer.files[0];
                  if (event.dataTransfer.files.length > 1) {
                    setRefusal(null);
                    setFileNotice('一次只能导入一个插件包文件。');
                  } else if (file) void choose(file);
                }}
              >
                <input
                  ref={input}
                  className="plugin-packages-dropzone-input"
                  type="file"
                  accept=".astral-plugin"
                  aria-label="选择插件包文件"
                  disabled={!!uploading}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void choose(file);
                  }}
                />
                <span className="plugin-packages-dropzone-icon">
                  <Upload size={22} />
                </span>
                <span className="plugin-packages-dropzone-title">选择或拖入插件包文件</span>
                <span className="plugin-packages-dropzone-hint">
                  文件扩展名是 .astral-plugin，压缩后不超过 1 MiB。
                </span>
              </label>
              {uploading && (
                <p className="plugin-packages-status" role="status">
                  {uploading}
                </p>
              )}
            </>
          )}
          {preview && info && (
            <>
              <section className="plugin-packages-card is-identity" aria-label="插件包">
                <div className="plugin-packages-card-head">
                  <span className="plugin-packages-icon">
                    <Package size={20} />
                  </span>
                  <div className="plugin-packages-id">
                    <h2>{info.name}</h2>
                    <p>
                      版本 {info.version} · {info.author.name}
                    </p>
                  </div>
                  <span className="plugin-packages-tag is-accent">
                    {preview.upgrade ? '替换已登记的版本' : '新插件'}
                  </span>
                </div>
                <p className="plugin-packages-identity-desc">{info.description}</p>
                <dl className="plugin-packages-facts is-wide">
                  <div>
                    <dt>插件 id</dt>
                    <dd>
                      <code>{info.id}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>作者</dt>
                    <dd>{info.author.name}</dd>
                  </div>
                  <div>
                    <dt>许可证</dt>
                    <dd>{info.license || '未注明'}</dd>
                  </div>
                  <div>
                    <dt>要求的星屿版本</dt>
                    <dd>{info.engines?.astral || '不限'}</dd>
                  </div>
                  <div>
                    <dt>文件大小</dt>
                    <dd>{bytes(preview.size)}</dd>
                  </div>
                  <div>
                    <dt>校验值</dt>
                    <dd>
                      <code title={preview.sha256}>{preview.sha256.slice(0, 12)}</code>
                    </dd>
                  </div>
                </dl>
              </section>
              <NoticeBox
                tone="info"
                text={
                  preview.upgrade
                    ? preview.upgrade.enabled
                      ? `将替换已登记的 ${preview.upgrade.from}（当前已启用），替换后保持启用状态。`
                      : `将替换已登记的 ${preview.upgrade.from}（当前已停用），替换后保持停用，需要手动启用。`
                    : '这是一个新的插件，导入后处于启用状态。'
                }
              />
              <section className="plugin-packages-card" aria-labelledby="plugin-permissions-title">
                <h2 className="plugin-packages-card-title" id="plugin-permissions-title">
                  插件可以做的事
                </h2>
                <p className="plugin-packages-card-note">
                  导入后，插件就可以做下面列出的这些事。没有列出的，它不能做。
                </p>
                <ul className="plugin-packages-permissions">
                  {preview.permissions.map((permission) => (
                    <li className="plugin-packages-permission" key={permission.key}>
                      <span className={`plugin-packages-risk is-${permission.risk}`}>
                        {riskName[permission.risk] ?? '中'}风险
                      </span>
                      <div className="plugin-packages-permission-copy">
                        <b>{permission.label}</b>
                        <p>{permission.detail}</p>
                        {permission.functions && (
                          <ul className="plugin-packages-permission-list">
                            {permission.functions.map((fn) => (
                              <li key={fn.name} className={fn.known ? undefined : 'is-unknown'}>
                                <code>{fn.name}</code>
                                {!fn.known && <span className="plugin-packages-unknown">星屿里没有这个功能</span>}
                                {fn.confirmation && <span className="plugin-packages-mark">需要用户确认</span>}
                                {fn.known && <p>{fn.description}</p>}
                              </li>
                            ))}
                          </ul>
                        )}
                        {permission.hosts && (
                          <div className="plugin-packages-hosts">
                            {permission.hosts.map((host) => (
                              <code key={host}>{host}</code>
                            ))}
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
              <section className="plugin-packages-card" aria-labelledby="plugin-functions-title">
                <h2 className="plugin-packages-card-title" id="plugin-functions-title">
                  提供的功能
                </h2>
                <ul className="plugin-packages-functions">
                  {preview.functions.map((fn) => (
                    <li className="plugin-packages-function" key={fn.id}>
                      <div className="plugin-packages-function-head">
                        <code>{fn.id}</code>
                        {fn.expose.includes('assistant') && (
                          <span className="plugin-packages-where">在助手中使用</span>
                        )}
                        {fn.expose.includes('page') && (
                          <span className="plugin-packages-where">在插件页面中使用</span>
                        )}
                        {fn.confirmation === 'required' && (
                          <span className="plugin-packages-mark">需要用户确认</span>
                        )}
                      </div>
                      <p>{fn.description}</p>
                    </li>
                  ))}
                </ul>
              </section>
              {preview.ui && (
                <section className="plugin-packages-card" aria-labelledby="plugin-page-title">
                  <h2 className="plugin-packages-card-title" id="plugin-page-title">
                    界面
                  </h2>
                  <p className="plugin-packages-card-note">
                    这个插件带一个页面，可以在插件页里打开。页面在隔离的区域里运行，不能联网。
                  </p>
                  <p className="plugin-packages-identity-line">
                    <b>{preview.ui.title}</b>
                    <code>{preview.ui.entry}</code>
                  </p>
                </section>
              )}
              <section className="plugin-packages-card is-plain">
                <details className="plugin-packages-files">
                  <summary>
                    文件
                    <span className="plugin-packages-files-count">
                      {preview.files.length} 个，共 {bytes(total)}
                    </span>
                    <ChevronDown size={16} />
                  </summary>
                  <ul>
                    {preview.files.map((file) => (
                      <li key={file.path}>
                        <File size={14} />
                        <code>{file.path}</code>
                        <span>{bytes(file.size)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              </section>
              {preview.warnings.map((warning) => (
                <NoticeBox
                  key={warning}
                  tone={warning.includes('相同') ? 'info' : 'warning'}
                  text={warning}
                />
              ))}
              {unknown && <NoticeBox tone="error" text={unknown} />}
            </>
          )}
        </div>
      </div>
      {preview && (
        <footer className="plugin-packages-flow-actions">
          <p className="plugin-packages-flow-hint">
            <Clock size={14} />
            <span>这份预览 5 分钟内有效，过期后需要重新上传。</span>
          </p>
          <div className="plugin-packages-flow-buttons">
            <button
              type="button"
              className="plugin-packages-button is-secondary"
              onClick={() => leave()}
            >
              放弃
            </button>
            <button
              type="button"
              className="plugin-packages-button is-primary"
              disabled={confirming}
              onClick={() => void confirmImport()}
            >
              {confirming ? '正在导入…' : '确认导入'}
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}

// Base64 of a file's bytes, built from slices so large files do not overflow the call stack.
async function base64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

export function PluginPackagePage({
  pkg,
  settings,
  theme,
  onBack,
}: {
  pkg: PackageView;
  settings: Settings;
  theme: Appearance;
  onBack: () => void;
}) {
  useBackLayer(true, onBack, 40);
  const [current, setCurrent] = useState(pkg);
  const [discovered, setDiscovered] = useState<PackageView | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready'>('loading');
  const [failure, setFailure] = useState<Fault | null>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const mounted = useRef<ReturnType<typeof createPluginUIHost> | null>(null);
  const loads = useRef(0);
  const alive = useRef(true);
  const checkSeq = useRef(0);
  const currentTheme = useRef(theme);
  currentTheme.current = theme;
  // Only the list of an administrator says who imported a package.
  const admin = pkg.importedBy !== undefined;
  // Read at call time: a new settings object must not rebuild the host, because
  // the page announces itself only once.
  const latest = useRef({ settings, pkg: current });
  latest.current = { settings, pkg: current };

  const check = useRef<() => Promise<boolean>>(null!);
  check.current = async () => {
    const seq = ++checkSeq.current;
    const { settings: activeSettings, pkg: baseline } = latest.current;
    let packages: PackageView[];
    try {
      const result = await api<{ packages: PackageView[] }>(
        activeSettings,
        '/plugin-packages',
        undefined,
        'GET',
        false,
        { fresh: true },
      );
      packages = result.packages;
    } catch {
      return false;
    }
    if (!alive.current || seq !== checkSeq.current) return false;
    const found = packages.find((item) => item.id === baseline.id);
    const nextFault = detectPackageChange(baseline, found, admin);
    if (!nextFault) return false;
    mounted.current?.detach();
    mounted.current = null;
    setDiscovered(found ?? null);
    setSession(null);
    setFailure(nextFault);
    return true;
  };

  useEffect(() => {
    alive.current = true;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    let active = true;
    api<Session>(settings, `/plugin-packages/${encodeURIComponent(current.id)}/ui/session`, {})
      .then((opened) => {
        if (active) setSession(opened);
      })
      .catch((error: Error & { status?: number }) => {
        if (active) setFailure((prev) => prev ?? (error.status === 404 ? 'missing' : 'unavailable'));
      });
    return () => {
      active = false;
    };
  }, [settings, current.id, attempt]);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!session || !element) return;
    const reduced =
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.motion === 'reduced';
    let settled = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    // The page runs in a frame with an opaque origin: the host answers only
    // this frame, only with the nonce of this session, and only for functions
    // the plugin exposes to the page.
    const host = createPluginUIHost({
      frame: () => element,
      nonce: session.nonce,
      describe: () => {
        // The page has answered. Show it after a short pause so loading is seen.
        settle ??= setTimeout(
          () => {
            settled = true;
            clearTimeout(watchdog);
            setPhase('ready');
          },
          reduced ? 0 : 400,
        );
        const active = latest.current.pkg;
        return {
          plugin: { id: active.id, name: active.name, version: active.version },
          title: session.title,
          theme: currentTheme.current,
          functions: pageFunctions(active).map((fn) => ({
            id: fn.id,
            description: fn.description,
            input: fn.input,
          })),
        };
      },
      run: async (fn: string, input: unknown) => {
        try {
          return (
            await api<{ result: unknown }>(
              latest.current.settings,
              `/plugin-packages/${encodeURIComponent(latest.current.pkg.id)}/functions/${encodeURIComponent(fn)}/run`,
              { input },
            )
          ).result;
        } catch (error) {
          await check.current();
          throw error;
        }
      },
    });
    mounted.current = host;
    watchdog = setTimeout(() => {
      if (settled) return;
      host.detach();
      if (mounted.current === host) mounted.current = null;
      setFailure((prev) => prev ?? 'expired');
    }, 15000);
    return () => {
      clearTimeout(settle);
      clearTimeout(watchdog);
      host.detach();
      if (mounted.current === host) mounted.current = null;
    };
  }, [session]);

  useEffect(() => {
    mounted.current?.theme(theme);
  }, [theme]);

  // The page fills the window below the top bar. Its offset is measured rather
  // than copied from the layout around it, so the surrounding padding can change.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => {
      const main = element.closest('main');
      if (!main) return;
      let top = 0;
      for (let node: Element | null = element; node; node = (node as HTMLElement).offsetParent)
        top += (node as HTMLElement).offsetTop;
      const style = getComputedStyle(main);
      // Whatever the page shows below this view, such as its footer, stays visible.
      let below = parseFloat(style.paddingBottom) || 0;
      const rowGap = parseFloat(style.rowGap) || 0;
      for (let node = element.nextElementSibling; node; node = node.nextElementSibling) {
        if (node.getClientRects().length) below += (node as HTMLElement).offsetHeight + rowGap;
      }
      const viewport =
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-viewport-height')) ||
        window.innerHeight;
      setHeight(Math.max(240, Math.floor(viewport - top - below)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  const reopen = () => {
    checkSeq.current += 1;
    loads.current = 0;
    if (discovered) {
      setCurrent(discovered);
      setDiscovered(null);
    }
    setSession(null);
    setFailure(null);
    setPhase('loading');
    setAttempt((value) => value + 1);
  };
  const fault = failure ? faults[failure] : null;
  const faultContext: FaultContext = {
    name: current.name,
    version: current.version,
    nextVersion: discovered?.version,
  };
  const src = session ? `${settings.url.replace(/\/$/, '')}${session.path}${session.entry}` : '';

  return (
    <div className="plugin-page" ref={root} style={height ? { height } : undefined}>
      <header className="plugin-page-header">
        <button type="button" className="plugin-page-back" onClick={onBack}>
          <ArrowLeft size={16} />
          <span>插件</span>
        </button>
        <div className="plugin-page-title">
          <h1>{current.name}</h1>
          <p>
            版本 {current.version} · {current.author.name}
          </p>
        </div>
      </header>
      <p className="plugin-page-note">
        <ShieldCheck size={14} />
        <span>页面由插件提供，在隔离区域中运行：它读不到星屿的登录状态，也不能联网。</span>
      </p>
      <div className="plugin-page-embed">
        {session && !failure && (
          <iframe
            key={attempt}
            ref={frame}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            title={`${session.title} 插件页面`}
            src={src}
            onLoad={() => {
              // The first document is the plugin page; a later one is not the
              // page that was opened, so the host stops answering the frame.
              if (++loads.current > 1) {
                mounted.current?.detach();
                mounted.current = null;
                setFailure('left');
              }
            }}
          />
        )}
        {phase === 'loading' && !failure && (
          <div className="plugin-page-skeleton" aria-live="polite">
            <p>正在打开插件页面…</p>
            <div className="plugin-page-bar ui-loop is-30" />
            <div className="plugin-page-bar ui-loop is-55" />
            <div className="plugin-page-bar ui-loop is-80" />
            <div className="plugin-page-block ui-loop" />
            <div className="plugin-page-bar ui-loop is-55" />
          </div>
        )}
        {fault && failure && (
          <div
            className={`plugin-page-fault${fault.tone === 'info' ? ' is-info' : ''}`}
            data-fault={failure}
            role={fault.tone === 'info' ? 'status' : 'alert'}
          >
            <span className="plugin-page-fault-icon">
              <fault.icon size={22} />
            </span>
            <h2>{fault.title(faultContext)}</h2>
            <p>{fault.text(faultContext)}</p>
            <div className="plugin-page-fault-actions">
              <button type="button" className="plugin-packages-button is-secondary" onClick={onBack}>
                返回插件列表
              </button>
              {fault.retry && (
                <button type="button" className="plugin-packages-button is-primary" onClick={reopen}>
                  重新打开
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
