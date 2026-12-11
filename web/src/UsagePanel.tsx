import { useEffect, useRef, useState } from 'react';
import { BarChart3, RefreshCw, ChevronDown } from 'lucide-react';
import { api } from './data';
import type { Settings } from './types';
import './UsagePanel.css';
type Totals = {
  requests: number;
  unknownUsage: number;
  unpriced: number;
  input: number;
  output: number;
  cacheHit: number;
  cacheMiss: number;
  costCny: string;
};
type Account = Totals & { id: string; username: string; displayName: string };
type UsageRequest = {
  id: string;
  owner: string;
  model: string;
  source: string;
  startedAt: string;
  tokens: { input: number | null; output: number | null } | null;
  costCny: string | null;
  reason: string | null;
};
type Report = {
  admin: boolean;
  since: string;
  coverage: string;
  total: Totals;
  accounts: Account[];
  requests: UsageRequest[];
  next: number | null;
  priceCard: {
    verifiedAt: string;
    source: string;
    models: Record<string, { offPeak: Record<string, string>; peak: Record<string, string> }>;
  };
};
const money = (v: string | null) =>
  v === null ? '待核算' : '¥' + (v.replace(/0+$/, '').replace(/\.$/, '') || '0');
const sourceLabel = (source: string) =>
  (
    ({
      assistant: '智能助手',
      computer: '电脑任务',
      'computer-legacy': '电脑任务',
      learning: '学习',
      mail: '邮件整理',
      'mail-agent': '邮件助手',
      'conversation-title': '对话命名',
      'assistant-compaction': '上下文压缩',
      'assistant-auxiliary': '缓存等辅助调用',
      'plugins/run': '文本插件',
      'plugins/wish': '插件许愿',
      'tarot/questions': '推荐问题',
      'tarot/interpret': '塔罗解读',
    }) as Record<string, string>
  )[source] || '其他AI功能';
const n = (v: number | null) => (v === null ? '未知' : v.toLocaleString('zh-CN'));
type UsageFilters = { from: string; to: string; account: string };
type UsageCell = string | { text: string; note?: string };
/** 同一份数据两种呈现：宽屏是表格，不宽于 768px 时是卡片，手机上不需要横向滚动。 */
function UsageTable({
  label,
  caption,
  columns,
  rows,
}: {
  label: string;
  caption?: string;
  columns: string[];
  rows: UsageCell[][];
}) {
  const text = (cell: UsageCell) => (typeof cell === 'string' ? cell : cell.text);
  const note = (cell: UsageCell) => (typeof cell === 'string' ? undefined : cell.note);
  return (
    <>
      <div className="usage-table-scroll">
        <table aria-label={label}>
          {caption && <caption>{caption}</caption>}
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, column) => (
                  column === 0 ? (
                    <th key={column} scope="row" className="usage-cell-name">
                      {text(cell)}
                      {note(cell) && <small>{note(cell)}</small>}
                    </th>
                  ) : (
                    <td key={column} className="usage-num">
                      {text(cell)}
                    </td>
                  )
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="usage-cards" aria-label={label}>
        {rows.map((row, index) => (
          <li key={index}>
            <b>{text(row[0])}</b>
            {note(row[0]) && <small>{note(row[0])}</small>}
            <dl>
              {columns.slice(1).map((column, column_) => (
                <div key={column}>
                  <dt>{column}</dt>
                  <dd className="usage-num">{text(row[column_ + 1])}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}
const day = (date: Date) => new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
export function UsagePanel({ settings }: { settings: Settings }) {
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 29 * 86400000))),
    [to, setTo] = useState(() => day(new Date())),
    [account, setAccount] = useState(''),
    [report, setReport] = useState<Report | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [applied, setApplied] = useState<UsageFilters | null>(null);
  const requestId = useRef(0);

  async function load(filters: UsageFilters, cursor?: number) {
    const id = ++requestId.current;
    const { from, to, account } = filters;
    setBusy(true);
    setError('');
    try {
      const q = new URLSearchParams({
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(account ? { account } : {}),
        ...(cursor ? { cursor: String(cursor) } : {}),
      });
      const r = await api<Report>(settings, '/usage?' + q, undefined, undefined, false, {
        fresh: true,
      });
      if (requestId.current !== id) return;
      if (!account) setAccounts(r.accounts);
      setApplied(filters);
      setReport((old) =>
        cursor && old ? { ...r, requests: [...old.requests, ...r.requests] } : r,
      );
    } catch (e) {
      if (requestId.current === id) setError((e as Error).message);
    } finally {
      if (requestId.current === id) setBusy(false);
    }
  }
  useEffect(() => {
    setReport(null);
    setApplied(null);
    setAccounts([]);
    setAccount('');
    if (settings.sessionToken) void load({ from, to, account: '' });
    else setBusy(false);
    return () => {
      requestId.current++;
    };
  }, [settings.url, settings.sessionToken]);
  if (!settings.sessionToken) return null;
  return (
    <section className="surface usage-panel" aria-label="账户用量与费用">
      <div className="section-title">
        <BarChart3 size={21} />
        <h2>账户用量与费用</h2>
      </div>
      <form
        className="usage-filters"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void load({ from, to, account });
        }}
      >
        <label>
          开始日期
          <input
            aria-label="用量开始日期"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          结束日期
          <input
            aria-label="用量结束日期"
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        {report?.admin && (
          <label>
            账户
            <select
              aria-label="用量账户"
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            >
              <option value="">全部账户</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.displayName} · {a.username}
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="submit" disabled={busy}>
          <RefreshCw size={15} className={busy ? 'spin' : ''} />
          查询
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {busy && !report && (
        <p className="usage-status" role="status">
          <RefreshCw size={14} className="spin" aria-hidden="true" />
          正在读取所选日期的用量…
        </p>
      )}
      {busy && report && (
        <p className="usage-status" role="status">
          <RefreshCw size={14} className="spin" aria-hidden="true" />
          正在读取用量…
        </p>
      )}
      {report && applied && (
        <>
          <p className="muted usage-period">
            查询结果 · {applied.from || '不限起始日期'} 至 {applied.to || '不限结束日期'} · 北京时间
          </p>
          <div className="usage-totals">
            <div>
              <span>已核算费用（人民币）</span>
              <strong className="usage-num">{money(report.total.costCny)}</strong>
            </div>
            <div>
              <span>已记录输入 / 输出 Token</span>
              <strong className="usage-num">
                {n(report.total.input)} / {n(report.total.output)}
              </strong>
            </div>
            <div>
              <span>已记录缓存命中 / 未命中</span>
              <strong className="usage-num">
                {n(report.total.cacheHit)} / {n(report.total.cacheMiss)}
              </strong>
            </div>
            <div>
              <span>计量记录</span>
              <strong className="usage-num">{n(report.total.requests)}</strong>
            </div>
          </div>
          {(report.total.unknownUsage > 0 || report.total.unpriced > 0) && (
            <p className="muted">
              {report.total.unknownUsage} 次用量未知，{report.total.unpriced}{' '}
              次费用待核算；已核算合计不含这些未知费用。
            </p>
          )}
          {report.admin && (
            <UsageTable
              label="各账户合计"
              caption="各账户合计"
              columns={['账户', '请求', '缓存命中', '未命中', '输出', '费用', '待核算']}
              rows={report.accounts.map((a) => [
                { text: a.displayName, note: a.username },
                n(a.requests),
                n(a.cacheHit),
                n(a.cacheMiss),
                n(a.output),
                money(a.costCny),
                String(a.unpriced),
              ])}
            />
          )}
          <details>
            <summary>
              <ChevronDown size={14} />
              调用明细
            </summary>
            <div className="usage-request-list">
              {report.requests.length === 0 ? (
                <p className="muted">所选日期没有已记录的模型请求。</p>
              ) : (
                report.requests.map((r) => (
                  <article key={r.id}>
                    <div>
                      <strong>{r.model}</strong>
                      <span>
                        {new Date(r.startedAt).toLocaleString('zh-CN', {
                          timeZone: 'Asia/Shanghai',
                          hour12: false,
                        })}
                      </span>
                    </div>
                    <div>
                      <span>
                        {report.admin
                          ? (report.accounts.find((a) => a.id === r.owner)?.displayName ||
                              '历史账户') + ' · '
                          : ''}
                        {sourceLabel(r.source)}
                      </span>
                      <span className="usage-num">
                        {n(r.tokens?.input ?? null)} 输入 · {n(r.tokens?.output ?? null)} 输出
                      </span>
                      <strong className="usage-num">{money(r.costCny)}</strong>
                    </div>
                    {r.reason && (
                      <small>
                        {(
                          {
                            usage_incomplete: '响应缺少完整用量',
                            request_time_missing: '请求起始时刻未知',
                            model_not_priced: '模型暂无已核验价格',
                            price_not_verified_for_date: '该日期价格未核验',
                            holiday_calendar_missing: '该年份节假日未核验',
                          } as Record<string, string>
                        )[r.reason] || '等待完整用量'}
                      </small>
                    )}
                  </article>
                ))
              )}
            </div>
            {report.next !== null && (
              <button type="button" disabled={busy} onClick={() => void load(applied, report.next!)}>
                更多明细
              </button>
            )}
          </details>
          <details>
            <summary>DeepSeek 官方单价</summary>
            <p className="muted">
              每百万 Token，按请求开始时的北京时间区分高峰、空闲时段。价格核验于{' '}
              {report.priceCard.verifiedAt}。
            </p>
            <UsageTable
              label="DeepSeek 官方单价"
              columns={['模型 / 时段', '缓存命中', '未命中', '输出']}
              rows={Object.entries(report.priceCard.models).flatMap(([model, bands]) =>
                Object.entries(bands).map(([band, r]) => [
                  { text: model, note: band === 'peak' ? '高峰' : '空闲' },
                  '¥' + r.cacheHit,
                  '¥' + r.cacheMiss,
                  '¥' + r.output,
                ]),
              )}
            />
            <a href={report.priceCard.source} target="_blank" rel="noreferrer">
              查看官方价格
            </a>
          </details>
          <p className="muted usage-note">
            从 {new Date(report.since).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}{' '}
            开始记录。{report.coverage} 此处为官网单价估算，实际扣费以 DeepSeek
            账单为准，独立搜索/抓取 API 费用不计入 Token 费用。
          </p>
        </>
      )}
    </section>
  );
}
