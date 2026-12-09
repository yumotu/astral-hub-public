import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CircleCheck, LoaderCircle, Monitor, Search } from 'lucide-react';
import { api } from './data';
import { demoDphFindings } from './investment-demo';
import type { Settings } from './types';

type TargetRef = { connectionId: string; projectId: string };
type Target = TargetRef & { projectName?: string; locationName?: string; label?: string };
type AvailableTarget = Target & { origin: 'remote' | 'computer' | 'server'; location?: string; online?: boolean };
type Preference = { target: Target | null; automatic: boolean };
export type InvestmentResearchFinding = {
  field: 'dividends' | 'valuation' | 'risk' | 'history' | 'profile' | 'evaluation' | 'watch';
  label?: string;
  value: string;
  sourceUrl: string;
  sourceTitle: string;
  asOf: string | null;
  updatedAt: string;
  stale?: boolean;
};
type Research = {
  findings: InvestmentResearchFinding[];
  status: 'idle' | 'pending' | 'running' | 'complete' | 'unavailable' | 'error';
  conversationId?: string | null;
  missing?: string[];
  canSubmit?: boolean;
  stale?: boolean;
};

const endpoint = '/investment/research';
const preferenceEndpoint = endpoint + '/preferences';
const emptyResearch: Research = { findings: [], status: 'idle' };
const demoTarget: Target = { connectionId: 'demo', projectId: 'demo', projectName: '投资查证', locationName: '本机 DPH 演示' };
const inProgress = (status: Research['status']) => status === 'pending' || status === 'running';
const sameTarget = (a: Target | null, b: Target) => a?.connectionId === b.connectionId && a.projectId === b.projectId;
const targetRef = ({ connectionId, projectId }: Target): TargetRef => ({ connectionId, projectId });
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

export function useInvestmentDphResearch({ settings, demo, kind, code, enabled, allowAutomatic, fields }: {
  settings: Settings;
  demo: boolean;
  kind: 'fund' | 'stock';
  code: string;
  enabled: boolean;
  allowAutomatic: boolean;
  fields: string[];
}) {
  const [record, setRecord] = useState<Research>(emptyResearch);
  const [preference, setPreference] = useState<Preference>({ target: demo ? demoTarget : null, automatic: demo });
  const [ready, setReady] = useState(demo);
  const [preferenceReady, setPreferenceReady] = useState(demo);
  const [submitting, setSubmitting] = useState(false);
  const [saving, setSaving] = useState<Preference | null>(null);
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [targets, setTargets] = useState<Target[]>(demo ? [demoTarget] : []);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const active = useRef<AbortController | null>(null);
  const autoAttempted = useRef('');
  const busy = useRef(false);
  const busyPreference = useRef(false);
  const path = endpoint + '?' + new URLSearchParams({ kind, code });
  const pending = inProgress(record.status);
  const missing = ready && record.missing ? record.missing : fields;
  const stale = record.stale || record.findings.some((item) => item.stale);
  const automaticallyEligible = record.canSubmit ?? (record.status === 'idle' || stale);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    active.current = controller;
    if (!demo) {
      const options = { signal: controller.signal, fresh: true };
      void api<Research>(settings, path, undefined, 'GET', false, options)
        .then((value) => { if (!controller.signal.aborted) setRecord(value); })
        .catch((cause) => { if (!controller.signal.aborted) setReadError(errorMessage(cause)); })
        .finally(() => { if (!controller.signal.aborted) setReady(true); });
      void api<Preference>(settings, preferenceEndpoint, undefined, 'GET', false, options)
        .then((value) => { if (!controller.signal.aborted) setPreference(value); })
        .catch((cause) => { if (!controller.signal.aborted) setActionError(errorMessage(cause)); })
        .finally(() => { if (!controller.signal.aborted) setPreferenceReady(true); });
    }
    return () => {
      controller.abort();
      if (active.current === controller) active.current = null;
    };
  }, [demo, enabled, path, settings]);

  useEffect(() => {
    if (!enabled || !pending) return;
    if (demo) {
      const timer = window.setTimeout(() => {
        const findings = demoDphFindings(kind, code);
        setRecord({ findings, status: findings.length ? 'complete' : 'unavailable', missing: fields.filter(
          (label) => !findings.some((item) => item.label === label),
        ) });
      }, 850);
      return () => window.clearTimeout(timer);
    }
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      let continuePolling = true;
      try {
        const value = await api<Research>(settings, path, undefined, 'GET', false, { signal: controller.signal, fresh: true });
        if (controller.signal.aborted) return;
        setRecord(value);
        setReadError('');
        continuePolling = inProgress(value.status);
      } catch (cause) {
        if (!controller.signal.aborted) setReadError(errorMessage(cause));
      }
      if (!controller.signal.aborted && continuePolling) timer = window.setTimeout(poll, 3_000);
    };
    timer = window.setTimeout(poll, 1_500);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [code, demo, enabled, fields, kind, path, pending, settings]);

  const submit = useCallback(async () => {
    const signal = active.current?.signal;
    if (!signal || busy.current || pending || !preference.target) return;
    busy.current = true;
    setActionError('');
    if (demo) {
      setRecord({ findings: [], status: 'running' });
      busy.current = false;
      return;
    }
    setSubmitting(true);
    try {
      const value = await api<Research>(settings, endpoint, { kind, code, target: targetRef(preference.target) }, 'POST', false, { timeout: 35_000 });
      if (signal.aborted) return;
      setRecord(value);
      setReadError('');
    } catch (cause) {
      if (signal.aborted) return;
      setActionError(errorMessage(cause));
      // The server may have created the job before the connection dropped. Read its
      // status before asking the user to submit any new work.
      try {
        const value = await api<Research>(settings, path, undefined, 'GET', false, { signal, fresh: true });
        if (!signal.aborted) setRecord(value);
      } catch { /* Keep the action error visible. */ }
    } finally {
      busy.current = false;
      if (!signal.aborted) setSubmitting(false);
    }
  }, [code, demo, kind, path, pending, preference.target, settings]);

  useEffect(() => {
    if (!ready || !preferenceReady || saving || readError || !allowAutomatic || !preference.automatic ||
      !preference.target || !missing.length || pending || !automaticallyEligible) return;
    const key = JSON.stringify([kind, code, targetRef(preference.target)]);
    if (autoAttempted.current === key) return;
    autoAttempted.current = key;
    void submit();
  }, [allowAutomatic, automaticallyEligible, code, kind, missing.length, pending, preference, preferenceReady, readError, ready, saving, submit]);

  async function save(next: Preference) {
    const signal = active.current?.signal;
    if (!signal || busyPreference.current) return;
    setActionError('');
    if (demo) { setPreference(next); return; }
    busyPreference.current = true;
    setSaving(next);
    try {
      const result = await api<Preference>(settings, preferenceEndpoint, {
        target: next.target ? targetRef(next.target) : null,
        automatic: next.automatic,
      }, 'PATCH', false, { timeout: 25_000 });
      if (!signal.aborted) setPreference({
        ...result,
        target: result.target && { ...next.target, ...result.target },
      });
    } catch (cause) {
      if (!signal.aborted) setActionError(errorMessage(cause));
    } finally {
      busyPreference.current = false;
      if (!signal.aborted) setSaving(null);
    }
  }

  async function loadTargets() {
    const signal = active.current?.signal;
    if (demo || !signal || loadingTargets) return;
    setActionError('');
    setLoadingTargets(true);
    try {
      const result = await api<{ targets: AvailableTarget[] }>(settings, endpoint + '/targets', undefined, 'GET', false, { signal, fresh: true, timeout: 25_000 });
      if (!signal.aborted) setTargets(result.targets.filter((item) =>
        item.origin === 'remote' && item.location === 'computer' && item.connectionId && item.projectId && item.online !== false,
      ));
    } catch (cause) {
      if (!signal.aborted) setActionError(errorMessage(cause));
    } finally {
      if (!signal.aborted) setLoadingTargets(false);
    }
  }

  return { record, missing, preference, ready, preferenceReady, saving: saving !== null,
    automaticChecked: saving?.automatic ?? preference.automatic, submitting, pending, stale,
    error: actionError || readError, targets, loadingTargets, submit, save, loadTargets };
}

type ResearchControl = ReturnType<typeof useInvestmentDphResearch>;

export function InvestmentDphSearch({ control, demo, onOpen }: {
  control: ResearchControl;
  demo: boolean;
  onOpen?: (conversationId: string) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const { preference, pending, saving, submitting, record, missing, targets, stale } = control;
  const waiting = pending || submitting;
  const complete = record.status === 'complete';
  const unavailable = record.status === 'unavailable';
  const hasFindings = record.findings.length > 0;
  const canSubmit = record.canSubmit ?? (!complete || stale);
  const statusText = waiting ? '查证中'
    : complete ? (stale ? '资料待刷新' : '已补充资料')
      : unavailable ? '待补充'
        : record.status === 'error' ? '查证中断' : '可查证';
  const statusDetail = waiting ? (hasFindings ? '查证完成前，下方保留上次查证结果。' : '结果和原始来源会自动补到下方详情。')
    : complete && !missing.length ? '查看下方字段里的来源链接和更新时间。'
      : complete ? '已把有来源的资料补到下方，未查到的字段继续标为待查。'
        : unavailable ? (hasFindings ? '本次未取得新的带来源资料，下方保留上次查证结果。' : '暂未取得带来源的资料，请确认本机 DPH 在线。')
          : record.status === 'error' ? (record.conversationId ? '本次查证未完成，可打开对话核对进展。' : '本次查证未完成，请确认本机 DPH 的运行状态。')
            : '只提交公开标的代码和缺失字段，查到的资料会补回下方详情。';
  const toggleTargets = () => {
    if (!choosing) void control.loadTargets();
    setChoosing(!choosing);
  };
  if (!missing.length && !record.findings.length && record.status === 'idle') return null;
  return <section className={`investment-dph${control.error ? ' investment-dph-error' : ''}`} aria-label="DPH 查找缺失字段">
    <div className="investment-dph-heading">
      <div>
        <h3><Search size={17} aria-hidden="true" />{demo ? 'DPH 查证演示' : '本机 DPH 资料查证'}</h3>
        <p role="status"><span className="investment-dph-status">
          {waiting ? <LoaderCircle className="spin" size={13} aria-hidden="true" /> : complete ? <CircleCheck size={13} aria-hidden="true" /> : null}
          {statusText}
        </span>{statusDetail}</p>
      </div>
      <div className="investment-dph-actions">
        {record.conversationId && onOpen && <button className="secondary" type="button" onClick={() => onOpen(record.conversationId!)}>查看 DPH 对话 <ArrowUpRight size={14} aria-hidden="true" /></button>}
        {!!missing.length && !waiting && canSubmit && <button className="secondary" type="button" disabled={saving || !control.ready} onClick={() => preference.target ? void control.submit() : toggleTargets()}>查找缺失资料</button>}
      </div>
    </div>
    {!!missing.length && <p>待查字段 · {missing.join('、')}</p>}
    <div className="investment-dph-control">
      <label><input type="checkbox" checked={control.automaticChecked} disabled={!preference.target || saving || !control.preferenceReady} onChange={(event) => void control.save({ ...preference, automatic: event.target.checked })} />打开标的详情时自动查证</label>
      <button className="secondary" type="button" disabled={saving || !control.preferenceReady} onClick={toggleTargets} aria-expanded={choosing}><Monitor size={14} aria-hidden="true" />{choosing ? '收起工作区' : preference.target ? preference.target.projectName || '本机工作区' : '选择本机 DPH'}</button>
    </div>
    {choosing && <div className="investment-dph-targets">
      {control.loadingTargets ? <p role="status">正在读取本机 DPH 工作区…</p> : targets.length ? targets.map((target) => <button key={JSON.stringify(targetRef(target))} className="secondary" type="button" disabled={saving} aria-pressed={sameTarget(preference.target, target)} onClick={() => {
        void control.save({ ...preference, target });
        setChoosing(false);
      }}>{target.projectName || target.label || target.projectId} · {target.locationName || '本机 DPH'}</button>) : <p>暂无可用的本机 DPH 工作区。配对并打开工作区后可在此选择。</p>}
    </div>}
    {control.error && <p className="error" role="alert">{control.error}</p>}
  </section>;
}
