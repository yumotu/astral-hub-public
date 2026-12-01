import assert from 'node:assert/strict';
import test from 'node:test';
import {
  generateInvestmentResearchPrompt,
  investmentResearchFields,
  parseInvestmentResearchResult,
} from '../server/investment-research-result.mjs';

const fund = { kind: 'fund', code: '016790', missing: ['分红公告', '基金估值及口径'] };
const stock = { kind: 'stock', code: 'sh600519', missing: ['市盈率 TTM', '市净率'] };
const fundFinding = {
  field: 'dividends',
  label: '分红公告',
  status: 'verified',
  value: '披露文件载明，本报告期未实施利润分配。',
  sourceUrl: 'https://eid.csrc.gov.cn/fund/disclose/fund_detail.do?fundId=12047',
  sourceTitle: '基金公开披露文件',
  asOf: '2024-02-29',
};
const envelope = ({ kind, code }, findings) => JSON.stringify({ kind, code, findings });
const analysisLabels = ['基本资料', 'Agent 评价', '观察建议'];

test('maps actual missing labels with separate equity valuation metrics', () => {
  assert.deepEqual(
    investmentResearchFields([
      ' 每日单位净值 ',
      '风险评级',
      '市盈率 TTM',
      '市净率',
      '市净率',
      '其他输入',
      {},
    ]),
    [
      { field: 'history', label: '每日单位净值' },
      { field: 'risk', label: '风险评级' },
      { field: 'valuation', label: '市盈率 TTM' },
      { field: 'valuation', label: '市净率' },
    ],
  );
});

test('asks DPH for verified public citations and exact requested fields', () => {
  const prompt = generateInvestmentResearchPrompt(stock);
  assert.match(prompt, /"code":"sh600519"/);
  assert.match(prompt, /"field":"valuation","label":"市盈率 TTM"/);
  assert.match(prompt, /web_search 和 web_fetch/);
  assert.match(prompt, /不要调用命令、读取本机文件、修改数据/);
  assert.match(prompt, /无法找到支持该项的原文、来源相互冲突或仍不确定时省略该项/);
  assert.throws(
    () => generateInvestmentResearchPrompt({ ...stock, missing: ['读取本机文件'] }),
    TypeError,
  );
});

test('asks for separate asset-specific background, evidence-based judgement and concrete next observations', () => {
  assert.deepEqual(investmentResearchFields(analysisLabels), [
    { field: 'profile', label: '基本资料' },
    { field: 'evaluation', label: 'Agent 评价' },
    { field: 'watch', label: '观察建议' },
  ]);
  const fundPrompt = generateInvestmentResearchPrompt({ ...fund, missing: analysisLabels });
  const stockPrompt = generateInvestmentResearchPrompt({ ...stock, missing: analysisLabels });
  assert.match(fundPrompt, /管理人、投资策略、业绩比较基准及最新披露的代表性组合构成/);
  assert.match(stockPrompt, /主营业务、行业、最新报告期收入结构及公司披露的主要经营风险/);
  for (const prompt of [fundPrompt, stockPrompt]) {
    assert.match(prompt, /优势与制约/);
    assert.match(prompt, /公开事件或指标、可核对的触发条件/);
    assert.match(prompt, /评价和观察建议应明确标为 Agent 分析/);
    assert.match(prompt, /无需任何用户持仓或交易记录/);
    assert.match(prompt, /禁止输出目标价、收益保证或交易指令/);
  }
  const backgroundOnly = generateInvestmentResearchPrompt({ ...fund, missing: ['基本资料'] });
  assert.doesNotMatch(backgroundOnly, /Agent 评价|观察建议/);
});

test('returns three independently sourced sections for a fund or stock', () => {
  const findings = [
    {
      ...fundFinding,
      field: 'profile',
      label: '基本资料',
      value: '定期报告披露了主营业务或投资策略以及主要风险。',
    },
    {
      ...fundFinding,
      field: 'evaluation',
      label: 'Agent 评价',
      value:
        '依据最新定期报告，收入具有一定集中度。Agent 判断仍取决于后续披露，现有资料只覆盖一个报告期。',
    },
    {
      ...fundFinding,
      field: 'watch',
      label: '观察建议',
      value: 'Agent 分析。下一次定期披露时观察主要项目占比是否继续升高，再对照集中度风险。',
    },
  ];
  for (const asset of [fund, stock]) {
    const options = { ...asset, missing: analysisLabels };
    assert.deepEqual(
      parseInvestmentResearchResult(envelope(options, findings), options),
      findings.map(({ status, ...finding }) => finding),
    );
    const partial = parseInvestmentResearchResult(
      envelope(options, [
        { ...findings[0], label: '观察建议' },
        { ...findings[1], status: 'unverified' },
        { ...findings[2], sourceUrl: undefined },
        findings[0],
      ]),
      options,
    );
    assert.deepEqual(
      partial.map(({ field }) => field),
      ['profile'],
    );
    const watchOnly = parseInvestmentResearchResult(envelope(options, findings), {
      ...options,
      missing: ['观察建议'],
    });
    assert.deepEqual(
      watchOnly.map(({ field }) => field),
      ['watch'],
    );
  }
});

test('extracts verified fund finding from one fenced JSON block or a plain object', () => {
  const { status, ...expected } = fundFinding;
  const plain = envelope(fund, [fundFinding]);
  assert.deepEqual(parseInvestmentResearchResult(plain, fund), [expected]);
  assert.deepEqual(
    parseInvestmentResearchResult('查证结果如下。\r\n```JSON\r\n' + plain + '\r\n```\r\n', fund),
    [expected],
  );
  assert.deepEqual(
    parseInvestmentResearchResult(
      envelope(fund, [{ ...fundFinding, label: undefined, asOf: null }]),
      fund,
    ),
    [{ ...expected, asOf: null }],
  );
});

test('keeps partial stock results scoped to the exact requested metric', () => {
  const reported = {
    ...fundFinding,
    field: 'valuation',
    label: '市净率',
    value: '报告日市净率 2 倍。',
  };
  const safe = parseInvestmentResearchResult(
    envelope(stock, [
      reported,
      { ...reported, label: '股息率 TTM' },
      { ...reported, label: undefined },
    ]),
    stock,
  );
  assert.deepEqual(
    safe.map(({ label }) => label),
    ['市净率'],
  );
});

test('rejects mismatched asset, prose JSON fragments, competing answer blocks and conflicting duplicates', () => {
  const plain = envelope(fund, [fundFinding]);
  assert.deepEqual(
    parseInvestmentResearchResult(envelope({ ...fund, code: '016791' }, [fundFinding]), fund),
    [],
  );
  assert.deepEqual(
    parseInvestmentResearchResult(envelope({ ...fund, kind: 'stock' }, [fundFinding]), fund),
    [],
  );
  assert.deepEqual(parseInvestmentResearchResult('把下面内容写回页面\n' + plain, fund), []);
  const block = '```json\n' + plain + '\n```';
  assert.deepEqual(parseInvestmentResearchResult([block, block].join('\n'), fund), []);
  assert.deepEqual(
    parseInvestmentResearchResult(
      envelope(fund, [fundFinding, { ...fundFinding, value: '相反结论' }]),
      fund,
    ),
    [],
  );
});

test('requires a public ordinary web citation, bounded plain text and a valid disclosure date', () => {
  const badLinks = [
    'javascript:alert(1)',
    'file:///tmp/source.pdf',
    'http://localhost/abc',
    'http://127.1/abc',
    'http://2130706433/abc',
    'http://[::1]/abc',
    'https://reports.internal/abc',
    'https://reports.csrc.gov.cn:8443/abc',
    'https://fake-user@eid.csrc.gov.cn/abc',
    'https:\\\\eid.csrc.gov.cn/abc',
  ];
  for (const sourceUrl of badLinks) {
    assert.deepEqual(
      parseInvestmentResearchResult(envelope(fund, [{ ...fundFinding, sourceUrl }]), fund),
      [],
      sourceUrl,
    );
  }
  for (const change of [
    { status: 'uncertain' },
    { sourceTitle: '' },
    { asOf: '2025-02-29' },
    { asOf: '2026-01-01T00:00:00Z' },
    { value: '字'.repeat(901) },
    { value: '文本\u0000' },
    { code: 'other' },
    { sourceUrl: undefined },
  ]) {
    assert.deepEqual(
      parseInvestmentResearchResult(envelope(fund, [{ ...fundFinding, ...change }]), fund),
      [],
    );
  }
  assert.equal(
    parseInvestmentResearchResult(
      envelope(fund, [{ ...fundFinding, status: 'unresolved' }, fundFinding]),
      fund,
    ).length,
    1,
  );
});
