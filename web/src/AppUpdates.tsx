import { useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Download, RefreshCw, LoaderCircle, PackageCheck } from 'lucide-react';
import type { z } from 'zod';
import { updateManifestSchema } from '../../shared/app-updates.mjs';
import appPackage from '../../package.json';
import { downloadableRelease } from '../../shared/app-downloads.mjs';
import { api } from './data';
import type { Settings } from './types';
import './app-updates.css';

type Release = z.infer<typeof updateManifestSchema>;
type Asset = Release['assets'][number];
type Platform = Asset['platform'];
type Progress = { state: string; received: number; total: number };
type Fact<T> = { state: 'unchecked' | 'unreadable' } | { state: 'read'; value: T };
const unchecked = { state: 'unchecked' } as const;
const platformNames: Record<Platform, string> = {
  'mac-arm64': 'Mac · Apple 芯片',
  'mac-x64': 'Mac · Intel 芯片',
  'win-x64': 'Windows · x64',
  android: 'Android',
};
const declaredVersion = /^\d+\.\d+\.\d+$/;
const releaseLabel = /^v?\d+\.\d+\.\d+(?:[.-][a-z\d]+)*$/i;
const githubLatestRelease = 'https://api.github.com/repos/yumotu/astral-hub-public/releases/latest';

function knownPlatform(value: unknown): Platform | null {
  return typeof value === 'string' && Object.hasOwn(platformNames, value)
    ? (value as Platform)
    : null;
}

function textFact(fact: Fact<string>) {
  if (fact.state === 'read') return fact.value;
  return fact.state === 'unreadable' ? '不可读' : '未核验';
}

const AndroidUpdates = registerPlugin<{
  status: () => Promise<Progress>;
  download: (v: { url: string; asset: Asset }) => Promise<{ ready: boolean }>;
  cancel: () => Promise<void>;
  install: () => Promise<{ opened: boolean }>;
  addListener: (
    event: 'progress',
    listener: (p: Progress) => void,
  ) => Promise<PluginListenerHandle>;
}>('AppUpdates');

export function AppUpdates({ settings }: { settings: Settings }) {
  return (
    <UpdatePanel
      key={JSON.stringify([settings.url, settings.sessionToken, settings.token])}
      settings={settings}
    />
  );
}

function UpdatePanel({ settings }: { settings: Settings }) {
  const android = Capacitor.getPlatform() === 'android' && Capacitor.isNativePlatform();
  const desktop = window.astralDesktop?.updates;
  const isDesktop = !android && (!!window.astralDesktop || location.protocol === 'astral:');
  const native = android || isDesktop;
  const [platform, setPlatform] = useState<Platform | null>(() =>
    android
      ? 'android'
      : isDesktop
        ? null
        : navigator.userAgent.includes('Windows')
          ? 'win-x64'
          : 'mac-arm64',
  );
  const [channel, setChannel] = useState<Fact<Release | null>>(unchecked);
  const [runtime, setRuntime] = useState<Fact<string>>(unchecked);
  const [github, setGithub] = useState<Fact<string>>(unchecked);
  const [progress, setProgress] = useState<Progress>({ state: 'idle', received: 0, total: 0 });
  const [readyCandidate, setReadyCandidate] = useState('');
  const [busy, setBusy] = useState<'check' | 'download' | 'install' | ''>('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const operation = useRef<AbortController | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    if (desktop && !android)
      void desktop
        .platform()
        .then((p) => {
          if (mounted.current) setPlatform(knownPlatform(p));
        })
        .catch(() => {});
    if (android)
      void AndroidUpdates.status()
        .then((p) => {
          if (mounted.current && p) setProgress(p);
        })
        .catch(() => {});
    const listener = android
      ? AndroidUpdates.addListener('progress', (p) => {
          if (mounted.current) setProgress(p);
        })
      : null;
    return () => {
      mounted.current = false;
      operation.current?.abort();
      void listener?.then((h) => h.remove()).catch(() => {});
    };
  }, [android, desktop]);

  const release = channel.state === 'read' ? channel.value : null;
  const asset = release?.assets.find((a) => a.platform === platform);
  const platformVersion = asset ? (asset.version ?? release?.version) : undefined;
  const platformCommit = asset ? (asset.commit ?? release?.commit) : undefined;
  const eligibleAsset =
    platform && downloadableRelease(release, appPackage.version, native, platform)
      ? asset
      : undefined;
  const candidate =
    platformVersion && eligibleAsset
      ? JSON.stringify([
          platformVersion,
          platformCommit,
          eligibleAsset.platform,
          eligibleAsset.sha256,
          eligibleAsset.bytes,
        ])
      : '';
  const downloading = busy === 'download' || progress.state === 'downloading';

  function start(kind: Exclude<typeof busy, ''>) {
    if (operation.current) return null;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(kind);
    setError('');
    setMessage('');
    return controller;
  }

  function finish(controller: AbortController) {
    if (operation.current !== controller) return;
    operation.current = null;
    if (mounted.current) setBusy('');
  }

  async function check() {
    const controller = start('check');
    if (!controller) return;
    const { signal } = controller;
    setChannel(unchecked);
    setRuntime(unchecked);
    setGithub(unchecked);
    async function observe<T>(read: () => Promise<T>, set: (fact: Fact<T>) => void) {
      try {
        const value = await read();
        if (!signal.aborted) set({ state: 'read', value });
      } catch {
        if (!signal.aborted) set({ state: 'unreadable' });
      }
    }
    const request = { signal, fresh: true, timeout: 6500 };
    try {
      await Promise.all([
        observe(async () => {
          const result = await api<{ release?: unknown }>(
            settings,
            '/updates?platform=all',
            undefined,
            'GET',
            false,
            request,
          );
          return result.release === null ? null : updateManifestSchema.parse(result.release);
        }, setChannel),
        observe(async () => {
          const health = await api<{ version?: string; releaseName?: string }>(
            settings,
            '/health',
            undefined,
            'GET',
            true,
            request,
          );
          if (!health.version || !declaredVersion.test(health.version)) throw new Error();
          const label = health.releaseName;
          return label && label !== health.version && releaseLabel.test(label)
            ? `${label}（运行版本 ${health.version}）`
            : health.version;
        }, setRuntime),
        observe(async () => {
          const response = await fetch(githubLatestRelease, {
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
          });
          if (!response.ok) throw new Error();
          const result = await response.json();
          if (typeof result?.tag_name !== 'string' || !releaseLabel.test(result.tag_name))
            throw new Error();
          return result.tag_name as string;
        }, setGithub),
      ]);
    } finally {
      finish(controller);
    }
  }

  async function download() {
    if (isDesktop || !candidate || !eligibleAsset || !platformVersion || downloading) return;
    const controller = start('download');
    if (!controller) return;
    setReadyCandidate('');
    try {
      const ticket = await api<{ path: string; asset: Asset }>(
        settings,
        '/updates/ticket',
        { version: platformVersion, platform: eligibleAsset.platform },
        'POST',
        false,
        { signal: controller.signal, timeout: 30000 },
      );
      if (controller.signal.aborted) return;
      if (
        typeof ticket?.path !== 'string' ||
        !/^\/api\/updates\/download\/[a-f0-9]{64}$/.test(ticket.path) ||
        !ticket.asset ||
        ticket.asset.platform !== eligibleAsset.platform ||
        ticket.asset.name !== eligibleAsset.name ||
        ticket.asset.sha256 !== eligibleAsset.sha256 ||
        ticket.asset.bytes !== eligibleAsset.bytes
      )
        throw new Error('下载凭据与当前渠道安装包不一致，请重新检查更新。');
      const url = new URL(ticket.path, settings.url || location.origin).href;
      if (android) {
        const result = await AndroidUpdates.download({ url, asset: eligibleAsset });
        if (result.ready && !controller.signal.aborted) {
          setReadyCandidate(candidate);
          setMessage('下载完成，SHA-256 校验通过。');
        }
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = eligibleAsset.name;
        document.body.append(link);
        link.click();
        link.remove();
        setMessage('已开始下载，可在浏览器下载列表中查看。');
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : '下载失败，请重新检查更新。');
    } finally {
      finish(controller);
    }
  }

  async function install() {
    if (!android || !candidate || readyCandidate !== candidate || progress.state !== 'ready')
      return;
    const controller = start('install');
    if (!controller) return;
    try {
      const result = await AndroidUpdates.install();
      if (result.opened && !controller.signal.aborted) setMessage('已打开系统安装确认。');
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : '无法打开安装包。');
    } finally {
      finish(controller);
    }
  }

  async function cancel() {
    operation.current?.abort();
    await AndroidUpdates.cancel().catch(() => {
      if (mounted.current) setError('无法取消下载。');
    });
  }

  const channelText =
    channel.state !== 'read'
      ? textFact(channel)
      : !release
        ? '暂无安装包'
        : !platform
          ? `${release.version} · 平台未核验`
          : platformVersion
            ? platformVersion
            : '当前平台暂无安装包';
  const channelStatus =
    channel.state !== 'read'
      ? ''
      : eligibleAsset && platformVersion
        ? `${native ? '发现新版本' : '可下载客户端'} ${platformVersion}`
        : !platform
          ? '当前平台未核验。'
          : !release || (native && asset)
            ? '当前渠道暂无更新'
            : '当前渠道没有此平台的安装包。';
  return (
    <section className="surface app-updates" aria-label="软件更新">
      <div className="section-title">
        <PackageCheck size={21} />
        <h2>软件更新</h2>
      </div>
      <dl className="app-update-facts">
        <div>
          <dt>{native ? '本机安装版本' : '当前网页版本'}</dt>
          <dd>{appPackage.version}</dd>
        </div>
        <div>
          <dt>应用内渠道{platform ? ` · ${platformNames[platform]}` : ''}</dt>
          <dd>{channelText}</dd>
        </div>
        <div>
          <dt>服务器运行版</dt>
          <dd>{textFact(runtime)}</dd>
        </div>
        <div>
          <dt>GitHub 正式发布标签</dt>
          <dd>{textFact(github)}</dd>
        </div>
      </dl>
      {channelStatus && (
        <p className="app-update-channel-status" role="status">
          {channelStatus}
        </p>
      )}
      {eligibleAsset &&
        release?.notes &&
        platformVersion === release.version &&
        platformCommit === release.commit && <p className="field-help">{release.notes}</p>}
      {!native && release && (
        <label className="field-label">
          安装平台
          <select
            aria-label="更新安装平台"
            className="standard-input"
            value={platform ?? ''}
            disabled={!!busy}
            onChange={(e) => setPlatform(knownPlatform(e.target.value))}
          >
            {Object.entries(platformNames).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="update-actions">
        <button
          type="button"
          className="secondary"
          disabled={!!busy || downloading}
          onClick={() => void check()}
        >
          {busy === 'check' ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
          {native ? '检查更新' : '获取客户端下载'}
        </button>
        {isDesktop && desktop && eligibleAsset && (
          <button
            type="button"
            className="secondary"
            disabled={!!busy}
            onClick={async () => {
              try {
                await desktop.openReleases();
              } catch {
                setError(
                  '请在浏览器中手动访问 https://github.com/yumotu/astral-hub-public/releases',
                );
              }
            }}
          >
            打开 GitHub 官方发布页
          </button>
        )}
        {!isDesktop && eligibleAsset && (
          <button
            type="button"
            className="primary"
            disabled={!!busy || downloading}
            onClick={() => void download()}
          >
            <Download size={15} />
            {native ? '下载更新' : '下载客户端'} {platformVersion}
          </button>
        )}
        {downloading && android && (
          <button type="button" className="secondary" onClick={() => void cancel()}>
            取消下载
          </button>
        )}
        {android && candidate && readyCandidate === candidate && progress.state === 'ready' && (
          <button
            type="button"
            className="primary"
            disabled={!!busy}
            onClick={() => void install()}
          >
            打开安装包
          </button>
        )}
        {!native && runtime.state === 'read' && (
          <button type="button" className="secondary" onClick={() => location.reload()}>
            刷新网页
          </button>
        )}
      </div>
      {isDesktop && eligibleAsset && (
        <p className="field-help">
          此桌面客户端尚无法验证安装包发布者。请在官方发布页手动选择 {platformVersion}{' '}
          的对应平台安装包。
        </p>
      )}
      {downloading && (
        <label className="field-help">
          正在下载{' '}
          {Math.min(100, Math.round((progress.received / Math.max(1, progress.total)) * 100))}%
          <progress max={Math.max(1, progress.total)} value={progress.received} />
        </label>
      )}
      {message && (
        <p className="field-help" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
