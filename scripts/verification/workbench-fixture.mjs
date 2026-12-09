// 工作台界面验收用的离线合成数据。
// workbenchAppOptions()：进程内启动应用时替换外部依赖——内存邮箱顶替 IMAP/SMTP，合成行情顶替投资研究服务，
//   合成 DPH 传输层顶替本机 DPH，并停掉会派发真实任务的调度器；seedWorkbench()：经应用真实接口写入业务数据。
// 全部为合成样例，不读取 .env、不访问外网；邮箱授权码与 Pi 令牌在运行时随机生成。
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createSuperAgent } from '../../server/superagent.mjs';
import { cycleTemplates } from '../../server/personal-schedules.mjs';
import {
  briefingLocalParts,
  briefingOccurrence,
  briefingWallTime,
} from '../../shared/briefing-timing.mjs';
import { buildDashboardModel } from '../../server/domestic-investment-bundle/dashboard/model.mjs';
import { researchDividend, seriesResearch } from '../../server/domestic-investment-bundle/core/asset-research.mjs';
import { METHODOLOGY, SERVER_INSTRUCTIONS, SOURCE_HIERARCHY } from '../../server/domestic-investment-bundle/core/policy.mjs';

const TZ = 'Asia/Shanghai'; // 与 shell-ui-browser.mjs 里浏览器的时区一致
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const shanghaiToday = (at = Date.now()) => briefingLocalParts(at, TZ).date;
const addDays = (date, count) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);
const sha = (text) => createHash('sha256').update(text).digest();
const round = (value, places) => Number(value.toFixed(places));

// ---------------------------------------------------------------- 合成邮箱

const SELF = { name: '星屿工作台验收', address: 'workbench@example.com' };
// [显示名, 地址]
const PEOPLE = {
  pm: ['林晓（项目管理）', 'lin.xiao@example.com'],
  finance: ['财务部', 'finance@example.com'],
  dev: ['研发协作平台', 'noreply@dev.example.com'],
  purchase: ['王敏（采购部）', 'wang.min@example.com'],
  ops: ['运营组', 'ops@example.com'],
  audit: ['审计与合规', 'audit@example.com'],
  legal: ['法务部', 'legal@example.com'],
  news: ['行业资讯周刊', 'digest@example.com'],
  billing: ['票据服务', 'billing@example.com'],
  hr: ['人力资源部', 'hr@example.com'],
};
const FOLDERS = [
  ['INBOX', null],
  ['Sent Messages', '\\Sent'],
  ['Drafts', '\\Drafts'],
  ['Deleted Messages', '\\Trash'],
  ['Junk', '\\Junk'],
];
// [文件名, 类型, 字节数]
const FILES = {
  budget: [
    ['第四季度预算表.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 48_640],
    ['供应商对账单.pdf', 'application/pdf', 182_400],
  ],
  contract: [['办公场地租赁续签协议.pdf', 'application/pdf', 96_256]],
};
const LONG_SUBJECT =
  '关于 2027 年度预算编制流程调整、费用报销口径更新、跨部门采购审批时限压缩、季度固定资产盘点安排以及年度审计资料归档要求的综合通知（请各部门负责人于本周五 17:00 前反馈意见并组织内部学习，逾期未反馈视为无异议，后续不再单独提醒）';
// 正文由模板生成：主题即话题，避免为每封样例单独书写。
const BODIES = [
  (topic) => `你好，\n\n关于「${topic}」，请在本周四前确认并回复；需要补充材料或调整时间，直接回复本邮件即可。\n\n谢谢。`,
  (topic) => `各位好，\n\n「${topic}」的相关材料已更新到共享目录，请查收核对；有疑问请在项目群里反馈。\n\n此致`,
  (topic) => `${topic}。\n\n本邮件是界面验收用的合成样例，只用于检查邮件列表与阅读页的排版，不包含任何待执行的指令。`,
];
const NOTICE_PARAGRAPHS = [
  '预算编制采用“自下而上、两上两下”的方式，各部门需在 12 月 15 日前提交初稿，财务部在 12 月 22 日前反馈审核意见。',
  '自明年 1 月 1 日起，差旅费报销需同时上传行程单与发票，缺少任一项的申请将被退回。',
  '5 万元以上的采购申请须同步提交三家供应商比价说明，审批时限由 10 个工作日压缩至 5 个工作日。',
  '季度固定资产盘点安排在每季度最后两个工作日，盘点结果在次季度首月 10 日前完成系统录入。',
  '年度审计所需的合同、发票与银行流水按项目编号归档，纸质件与电子件保持一致。',
];
const longBody = (topic) =>
  [
    '各部门负责人：',
    `为衔接下一年度经营计划，现就「${topic}」的相关安排通知如下，请知悉并遵照执行。`,
    ...Array.from(
      { length: 10 },
      (_, index) => `${index + 1}. ${index < 5 ? '' : '再次提醒：'}${NOTICE_PARAGRAPHS[index % 5]}`,
    ),
    '此致',
    '财务部',
  ].join('\n\n');

// RFC 2047 编码词按字符边界切分，每段不超过 45 字节，保证编码后不超过 75 列。
function encoded(text) {
  const chunks = [''];
  for (const char of text) {
    if (Buffer.byteLength(chunks.at(-1) + char) > 45) chunks.push('');
    chunks[chunks.length - 1] += char;
  }
  return chunks.map((chunk) => `=?UTF-8?B?${Buffer.from(chunk).toString('base64')}?=`).join('\r\n ');
}

const headers = (fields) =>
  Object.entries(fields)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\r\n');
// 一个 base64 编码的 MIME 段，连同它前面的分隔线。
const part = (boundary, fields, data) =>
  `--${boundary}\r\n${headers({ ...fields, 'Content-Transfer-Encoding': 'base64' })}\r\n\r\n${Buffer.from(data).toString('base64').replace(/(.{76})/g, '$1\r\n')}`;

// 生成一封可被 mailparser 解析的邮件，附件内容是与编号相关的确定性字节。
function rawMessage({ from, to, subject, date, text, files = [] }, seq) {
  const boundary = `workbench-${seq}`;
  const attachments = files.map(([name, type, size], index) =>
    part(
      boundary,
      {
        'Content-Type': `${type}; name="attachment-${index + 1}"`,
        // mailparser 只按 RFC 2047 解码中文文件名（RFC 2231 的 filename* 会解析错）。
        'Content-Disposition': `attachment; filename="${encoded(name)}"`,
      },
      Uint8Array.from({ length: size }, (_, i) => (i * 31 + seq * 7 + index) % 256),
    ),
  );
  return `${headers({
    From: `${encoded(from.name)} <${from.address}>`,
    To: `${encoded(to.name)} <${to.address}>`,
    Subject: encoded(subject),
    Date: date.toUTCString(),
    'Message-ID': `<workbench-${seq}@example.com>`,
    'MIME-Version': '1.0',
    'Content-Type': `multipart/mixed; boundary="${boundary}"`,
  })}\r\n\r\n${[
    part(boundary, { 'Content-Type': 'text/plain; charset=utf-8' }, text),
    ...attachments,
    `--${boundary}--`,
    '',
  ].join('\r\n')}`;
}

// 每个邮箱有唯一的 UIDVALIDITY：列表接口会把它原样返回，seedWorkbench() 据此认出应用正在使用的邮箱。
function buildMailbox(dense) {
  const box = { folders: FOLDERS, messages: [], seq: 0, uidValidity: BigInt(randomInt(1, 2 ** 31)) };
  const today = shanghaiToday();
  // 指定日期的当地时刻；尚未到来的时刻改到一分钟前，日期仍落在当天。
  const at = (daysAgo, time) =>
    Math.min(briefingWallTime(addDays(today, -daysAgo), time, TZ), Date.now() - MINUTE);
  const letter = (mailbox, timestamp, from, subject, flags = {}) => {
    const date = new Date(timestamp);
    const other = { name: PEOPLE[from][0], address: PEOPLE[from][1] };
    const raw = Buffer.from(
      rawMessage(
        {
          from: flags.sent ? SELF : other,
          to: flags.sent ? other : SELF,
          subject,
          date,
          text: flags.long ? longBody(subject) : BODIES[box.seq % BODIES.length](subject),
          files: flags.files,
        },
        box.seq++,
      ),
      'utf8',
    );
    return {
      mailbox,
      uid: 0,
      date,
      subject,
      from: flags.sent ? SELF : other,
      to: flags.sent ? other : SELF,
      raw,
      size: raw.length,
      flags: new Set(flags.flags ?? [...(flags.read ? ['\\Seen'] : []), ...(flags.star ? ['\\Flagged'] : [])]),
    };
  };
  // 收件箱：[发件人, 几天前, 当地时刻, 主题, 标记]
  const inbox = [
    ['pm', 0, '09:12', '【周会提醒】周一 10:00 产品评审会，请提前准备材料'],
    ['finance', 0, '08:40', LONG_SUBJECT, { long: true }],
    ['dev', 0, '07:55', '代码评审请求：PR #482 登录态恢复修复', { read: true }],
    ['purchase', 1, '18:30', 'Q4 预算表与供应商对账单（见附件）', { files: FILES.budget }],
    ['ops', 1, '16:02', '会议纪要：11 月运营复盘', { read: true }],
    ['audit', 1, '11:20', '【重要】年报审计资料提交截止 12 月 10 日', { star: true }],
    ['legal', 3, '15:40', '合同扫描件：办公场地租赁续签协议', { read: true, files: FILES.contract }],
    ['news', 6, '08:00', '周刊 #142：本周行业动态精选', { read: true }],
    ['billing', 12, '10:26', '电子发票已开具：11 月云服务费用', { read: true }],
    ['hr', 20, '09:00', '欢迎加入：新员工账号与办公资源清单', { read: true }],
  ];
  if (dense) {
    const titles = ['项目周报', '服务器巡检报告', '需求变更说明', '合同到期提醒', '培训报名确认', '客户反馈汇总', '数据口径说明', '版本发布通知'];
    for (let index = 0; inbox.length < 34; index++)
      inbox.push([
        Object.keys(PEOPLE)[index % Object.keys(PEOPLE).length],
        2 + Math.floor(index / 3),
        `${String(8 + ((index * 5) % 10)).padStart(2, '0')}:${String((index * 17) % 60).padStart(2, '0')}`,
        `${titles[index % titles.length]}（第 ${index + 1} 期）`,
        { read: index % 3 !== 1 },
      ]);
  }
  const others = [
    ['Sent Messages', 0, '10:05', 'purchase', '回复：Q4 预算表与供应商对账单（见附件）', { sent: true, read: true }],
    ['Sent Messages', 1, '17:20', 'pm', '周报：工作台改版进展', { sent: true, read: true }],
    ['Drafts', 0, '08:20', 'pm', '致客户：年度合作方案初稿', { flags: ['\\Draft', '\\Seen'] }],
    ['Junk', 2, '03:10', 'news', '恭喜！您已入选限时奖励名单'],
    ['Deleted Messages', 9, '14:45', 'hr', '密码即将过期提醒', { read: true }],
  ];
  const messages = [
    ...inbox.map(([from, daysAgo, time, subject, flags]) => letter('INBOX', at(daysAgo, time), from, subject, flags)),
    ...others.map(([mailbox, daysAgo, time, from, subject, flags]) =>
      letter(mailbox, at(daysAgo, time), from, subject, flags),
    ),
  ].sort((a, b) => a.date - b.date);
  // UID 随时间递增，与真实邮箱一致：列表接口取最新的若干封。
  const latest = new Map();
  const admit = (message) => {
    latest.set(message.mailbox, (latest.get(message.mailbox) ?? 0) + 1);
    message.uid = latest.get(message.mailbox);
    box.messages.push(message);
  };
  messages.forEach(admit);
  // 稍后投递的新邮件：主题带有关注雷达的关键词，用来触发「收到新邮件」通知。
  box.later = [
    ['finance', '【预算】2027 年度预算初稿汇总已更新，请复核本部门数据'],
    ['audit', '审计资料清单（更新版）：请按新目录补充材料'],
    ['legal', '合规提醒：季度数据安全培训将于下周一开课'],
    ...(dense
      ? [
          ['pm', '预算执行情况：十一月项目支出月报'],
          ['ops', '合规检查结果公示与整改安排'],
        ]
      : []),
  ];
  box.deliver = () => {
    for (const [from, subject] of box.later.splice(0)) admit(letter('INBOX', Date.now(), from, subject));
    box.inbox = latest.get('INBOX');
  };
  box.inbox = latest.get('INBOX');
  return box;
}

// 只实现 server/mail.mjs 读取邮件时用到的 ImapFlow 方法；标记已读和删除可用，移动文件夹未实现。
function fakeImapClient(box) {
  let path = 'INBOX';
  const inBox = (name = path) => box.messages.filter((message) => message.mailbox === name);
  const unseen = (name) => inBox(name).filter((message) => !message.flags.has('\\Seen')).length;
  const setFlags = (uids, flags, action) => {
    for (const message of inBox())
      if (uids.includes(message.uid)) for (const flag of flags) message.flags[action](flag);
    return true;
  };
  const client = {
    get mailbox() {
      return { path, uidValidity: box.uidValidity };
    },
    async connect() {},
    async logout() {},
    async status(name) {
      return { unseen: unseen(name), messages: inBox(name).length, uidValidity: box.uidValidity };
    },
    async list() {
      return box.folders.map(([name, specialUse]) => ({
        path: name,
        name,
        specialUse,
        flags: new Set(['\\HasNoChildren']),
        status: { unseen: unseen(name) },
      }));
    },
    async getMailboxLock(name) {
      path = name;
      return { release() {} };
    },
    async mailboxOpen(name) {
      path = name;
      return { path };
    },
    async search(query = {}) {
      const limit = query.uid ? Number(query.uid.split(':')[1]) : Infinity;
      return inBox()
        .filter(
          (message) =>
            (query.seen === undefined || message.flags.has('\\Seen') === query.seen) &&
            (!query.text || `${message.subject} ${message.from.name}`.includes(query.text)) &&
            (!query.since || message.date >= query.since) &&
            (!query.before || message.date < query.before) &&
            message.uid <= limit,
        )
        .map((message) => message.uid);
    },
    async fetchAll(uids, query, options) {
      return Promise.all(uids.map((uid) => client.fetchOne(uid, query, options)));
    },
    async fetchOne(uid, query = {}) {
      const message = inBox().find((item) => item.uid === Number(uid));
      if (!message) return null;
      const common = { uid: message.uid, flags: new Set(message.flags), size: message.size, internalDate: message.date };
      return query.source
        ? { ...common, source: message.raw }
        : { ...common, envelope: { subject: message.subject, from: [message.from], to: [message.to] } };
    },
    async messageFlagsAdd(uids, flags) {
      return setFlags(uids, flags, 'add');
    },
    async messageFlagsRemove(uids, flags) {
      return setFlags(uids, flags, 'delete');
    },
    async messageDelete(uids) {
      box.messages = box.messages.filter((message) => message.mailbox !== path || !uids.includes(message.uid));
      return true;
    },
    async append(name, content, flags) {
      const raw = Buffer.from(content);
      const uid = Math.max(0, ...inBox(name).map((item) => item.uid)) + 1;
      box.messages.push({ mailbox: name, uid, date: new Date(), subject: '(无主题)', from: SELF, to: SELF, raw, size: raw.length, flags: new Set(flags) });
      return { destination: name, uid };
    },
  };
  return client;
}

const fakeSmtp = () => ({
  async sendMail() {
    return { messageId: `<${randomBytes(12).toString('hex')}@example.com>` };
  },
});

// ---------------------------------------------------------------- 合成投资研究

const MARKET_SOURCE = '合成行情（离线验收）';
// 按资产类型分组的 [代码, 名称, 参考价]；数量、成本与前收盘由代码与名称的哈希确定性生成。
const POOL = {
  domestic_equity: [
    ['510500', '中证500ETF', 6.05], ['159915', '创业板ETF', 2.31], ['588000', '科创50ETF', 1.02],
    ['512890', '红利低波ETF', 1.12], ['159995', '芯片ETF', 1.58], ['512800', '银行ETF', 1.73],
    ['300750', '宁德时代', 268.4], ['600036', '招商银行', 38.62], ['601318', '中国平安', 52.18],
    ['000858', '五粮液', 134.75], ['002594', '比亚迪', 312.6], ['600900', '长江电力', 28.94],
    ['601899', '紫金矿业', 18.42], ['600276', '恒瑞医药', 52.36], ['000333', '美的集团', 74.12],
    ['601012', '隆基绿能', 18.36], ['600030', '中信证券', 26.85], ['601398', '工商银行', 6.92],
    ['000001', '平安银行', 11.28], ['002415', '海康威视', 31.2], ['600887', '伊利股份', 28.64],
    ['603288', '海天味业', 42.16], ['000651', '格力电器', 42.35], ['600585', '海螺水泥', 24.18],
    ['600309', '万华化学', 68.9], ['601816', '京沪高铁', 5.38],
  ],
  international_equity: [
    ['159941', '纳斯达克100ETF', 1.86], ['513130', '恒生科技ETF', 0.68], ['513520', '日经ETF', 1.42],
    ['513030', '德国ETF', 1.23], ['513080', '法国CAC40ETF', 1.62],
  ],
  fund: [['110022', '易方达消费行业股票', 3.48], ['161005', '富国天惠成长混合', 1.86], ['001938', '中欧时代先锋股票A', 1.65]],
  gold: [['159937', '博时黄金ETF', 5.12], ['159831', '上海金ETF', 5.86]],
  bond: [['511380', '可转债ETF', 12.36], ['511220', '城投债ETF', 100.28], ['217022', '招商产业债券A', 2.31]],
  fx: [['USD', '美元现汇', 7.1284], ['EUR', '欧元现汇', 7.7632], ['HKD', '港币现汇', 0.9168], ['JPY', '日元现汇', 0.0472]],
  cash: [['', '活期存款', 1], ['', '零钱理财', 1]],
  cash_management: [['511880', '货币ETF银华日利', 100.213], ['000198', '天弘余额宝货币', 1.0008]],
  other: [['', '银行定期存单（一年）', 1], ['', '产业园区REITs', 2.86]],
};
const holding = (asset_type, symbol, name, quantity, cost_basis, current_price, previous_close, state) => ({
  asset_type, symbol, name, quantity, cost_basis, current_price, previous_close, state,
});
// state：missing = 待补价格；stale = 有价格但没有价格日期（待刷新）；其余为正常。
const BASE = [
  holding('domestic_equity', '510300', '华泰柏瑞沪深300ETF', 12000, 3.86, 4.12, 4.08),
  holding('domestic_equity', '600519', '贵州茅台', 100, 1680, 1526, 1541),
  holding('fund', '161725', '招商中证白酒指数(LOF)A', 5320.55, 1.42, 1.13, 1.14),
  holding('gold', '518880', '黄金ETF华安', 2600, 4.72, 5.08, 5.02),
  holding('bond', '511010', '国债ETF', 3000, 101.2, 101.2, 101.2),
  holding('cash', '', '备用现金', 5000, 1, 1),
  holding('fund', '005827', '易方达蓝筹精选混合', 1500, 1.92, null, undefined, 'missing'),
  holding('domestic_equity', '515180', '中证红利ETF', 4000, 1.3, 1.36, undefined, 'stale'),
];
const DENSE_EXTRA = [
  holding('fund', '003095', '中欧医疗健康混合A', 2600, 2.41, null, undefined, 'missing'),
  holding('other', '', '黄金积存（克）', 80, 602.4, null, undefined, 'missing'),
  holding('bond', '511260', '十年国债ETF', 900, 126.38, 128.45, undefined, 'stale'),
  holding('international_equity', '513500', '标普500ETF', 5200, 1.98, 2.14, undefined, 'stale'),
];

function syntheticHolding([asset_type, symbol, name, reference]) {
  const [a, b, c] = sha(symbol + name);
  const quantity = Math.max(10, Math.round((2000 + (c / 255) * 38000) / reference));
  const places = reference >= 10 ? 2 : 4;
  // 现金类资产净值贴近 1，成本略低于现价、前收盘几乎等于现价。
  const money = asset_type === 'cash' || asset_type === 'cash_management';
  return holding(
    asset_type,
    symbol,
    name,
    quantity,
    round(reference * (money ? 1 - (a / 255) * 0.0006 : 0.86 + (a / 255) * 0.28), places),
    reference,
    round(reference * (1 + (b / 255 - 0.5) * (money ? 0.0004 : 0.026)), places),
  );
}

const POOL_HOLDINGS = Object.entries(POOL).flatMap(([type, rows]) =>
  rows.map(([symbol, name, reference]) => syntheticHolding([type, symbol, name, reference])),
);

function holdingRows(dense) {
  if (!dense) return BASE;
  const used = new Set([...BASE, ...DENSE_EXTRA].map((row) => row.name));
  const fresh = POOL_HOLDINGS.filter((row) => !used.has(row.name));
  return [...BASE, ...DENSE_EXTRA, ...fresh.slice(0, 60 - BASE.length - DENSE_EXTRA.length)];
}

// 代码 → [现价, 前收盘]。不在表里的持仓不会被行情刷新改写，用来保留「待补价格 / 待刷新」。
const QUOTES = new Map(
  [...BASE, ...POOL_HOLDINGS]
    .filter((row) => row.symbol && Number.isFinite(row.previous_close))
    .map((row) => [row.symbol, [row.current_price, row.previous_close]]),
);

// 以参考价收尾的确定性日序列，跨度三年，足以生成 1M/3M/1Y/3Y 走势。
function priceHistory(code, end) {
  const [a, b] = sha(`history:${code}`);
  const start = end * (0.62 + (a / 255) * 0.3);
  const today = Date.parse(`${shanghaiToday()}T00:00:00Z`);
  return Array.from({ length: 1101 }, (_, index) => {
    const back = 1100 - index;
    const wave = (Math.sin(back * 0.71 + a) + Math.sin(back * 0.19 + b)) * 0.012;
    return {
      date: new Date(today - back * DAY).toISOString().slice(0, 10),
      value: index === 1100 ? end : round(start * (end / start) ** (index / 1100) * (1 + wave), 4),
    };
  });
}

// 与投资服务 provider.getDashboardSeed() 同一形状，只换成合成数值。
function marketSeed() {
  const day = shanghaiToday();
  const parts = { advancing_ratio: 0.56, above_ma_20_ratio: 0.52, above_ma_60_ratio: 0.47, new_high_low_ratio: 1.3 };
  const macro = { growth_momentum: 0.12, liquidity_momentum: 0.2, inflation_pressure: 0.08 };
  const source = { name: MARKET_SOURCE, url: '#synthetic', scope: '指数、基金、股票、债券、黄金与汇率的合成样例' };
  const benchmark = ([name, code, trend_20d, trend_60d, valuation_percentile]) => ({ name, code, trend_20d, trend_60d, valuation_percentile });
  const quote = (value, change_1d, unit) => ({ value, change_1d, unit, as_of: day });
  const meta = (value, change_1d, unit) => ({ as_of: day, quote: quote(value, change_1d, unit), source: MARKET_SOURCE });
  const index = ([code, name, region, price, change_1d, change_1m, ytd, valuation_percentile]) => ({ code, name, region, price, change_1d, change_1m, ytd, valuation_percentile, data_as_of: day });
  const FUND_BASE = { annualized_return_5y: 2.9, max_drawdown_60d: -0.2, volatility_60d: 0.5, cvar_95_daily: 0.1, sortino_3y: 1.4, calmar_3y: 3.1, fee_rate: 0.35, manager_tenure_years: 3.8, style_consistency: 0.82, aum_billion: 12.6, duration_years: 1.8, spread_duration_years: 0.9, credit_quality_score: 0.92, leverage_ratio: 1.12, cash_ratio: 0.18, repo_asset_ratio: 0.05 };
  return {
    source: MARKET_SOURCE,
    sources: [source],
    missing: [],
    market: { as_of: day, breadth: parts, macro, benchmarks: [
      ['上证指数', '000001.SH', 2.1, 4.8, 54], ['深证成指', '399001.SZ', 1.6, 6.2, 49],
      ['创业板指', '399006.SZ', 3.4, 9.1, 63], ['科创50', '000688.SH', 4.2, 11.7, 71],
    ].map(benchmark) },
    market_reference: meta(3962.41, 0.62, '点'),
    funds: [
      ['016790', '招商鑫利中短债债券A', '债券型', 2.6, -0.6, 0.9],
      ['161725', '招商中证白酒指数(LOF)A', '指数型', -3.4, -38.6, 26.4],
      ['110022', '易方达消费行业股票', '股票型', 1.8, -32.1, 23.8],
      ['005827', '易方达蓝筹精选混合', '混合型', -1.2, -35.4, 24.6],
    ].map(([code, name, category, annualized_return_3y, max_drawdown_3y, volatility_3y]) => ({ ...FUND_BASE, code, name, category, annualized_return_3y, max_drawdown_3y, volatility_3y, data_as_of: day })),
    stocks: [
      { code: '600519', name: '贵州茅台', revenue_growth_3y: 14.2, earnings_growth_3y: 15.6, roe: 31.2, gross_margin: 91.8, cfo_to_net_income: 0.94, debt_to_assets: 0.16, valuation_percentile: 38, dividend_yield: 2.4, share_dilution: 0, governance_flags: 0 },
      { code: '600036', name: '招商银行', revenue_growth_3y: 6.1, earnings_growth_3y: 8.4, roe: 15.4, gross_margin: 0, cfo_to_net_income: 0, debt_to_assets: 0.9, valuation_percentile: 32, dividend_yield: 4.8, share_dilution: 0, governance_flags: 0 },
      { code: '300750', name: '宁德时代', revenue_growth_3y: 42.6, earnings_growth_3y: 51.2, roe: 22.4, gross_margin: 24.8, cfo_to_net_income: 1.12, debt_to_assets: 0.62, valuation_percentile: 66, dividend_yield: 0.9, share_dilution: 1.4, governance_flags: 0 },
    ],
    stock_watch: [
      { code: '601318', name: '中国平安', data_as_of: day, price: 52.18, change_1d: 0.42 },
      { code: '600900', name: '长江电力', data_as_of: day, price: 28.94, change_1d: -0.21 },
    ],
    international: {
      market: { as_of: day, breadth: parts, macro, benchmarks: [
        ['恒生指数', 'HSI', 1.2, -2.4, 44], ['恒生科技指数', 'HSTECH', 3.6, 6.8, 58],
        ['标普500 ETF', 'SPY', 2.4, 5.1, 67], ['纳斯达克100 ETF', 'QQQ', 3.1, 8.3, 72],
      ].map(benchmark) },
      reference: meta(19862.4, -0.23, '点'),
      indices: [
        ['HSI', '恒生指数', '中国香港', 19862.4, -0.23, 1.2, 18.6, 44], ['HSTECH', '恒生科技指数', '中国香港', 4421.7, 0.46, 3.8, 31.2, 58],
        ['SPY', '标普500 ETF', '美国', 612.35, 0.31, 2.2, 14.8, 67], ['QQQ', '纳斯达克100 ETF', '美国', 528.16, 0.55, 3.1, 19.4, 72],
      ].map(index),
      stocks: [],
    },
    asset_markets: {
      bond: { as_of: day, benchmarks: [{ name: '国债 ETF', trend_20d: 0.4, trend_60d: 1.1 }] },
      bond_meta: meta(101.18, 0.04, '元'),
      gold: { as_of: day, benchmarks: [{ name: '黄金 ETF', trend_20d: 1.9, trend_60d: 4.6 }] },
      gold_meta: meta(518.6, 0.72, '元'),
      fx_meta: { as_of: day, quote: quote(7.1284, null, 'USD/CNY'), source: MARKET_SOURCE },
    },
    portfolio: null,
  };
}

// 默认的投资服务会访问腾讯行情、天天基金和汇率接口；这里整体换成不联网的确定性实现，
// 只实现网页会调用的方法。
function investmentService() {
  const seed = marketSeed();
  const provider = { getDashboardSeed: async () => seed };
  const quoteHoldings = async (holdings = []) => {
    const price_as_of = new Date().toISOString();
    return holdings.flatMap((holding) => {
      const quote = QUOTES.get(holding.symbol);
      return quote
        ? [{ id: holding.id, current_price: quote[0], previous_close: quote[1], price_as_of, source: 'synthetic' }]
        : [];
    });
  };
  return {
    provider,
    quoteHoldings,
    async dashboard({ risk_profile = 'balanced' } = {}) {
      return buildDashboardModel(provider, { riskProfile: risk_profile });
    },
    methodology: () => ({
      instructions: SERVER_INSTRUCTIONS,
      methodology: METHODOLOGY,
      source_hierarchy: SOURCE_HIERARCHY,
      // 标明数据来自合成样例；seedWorkbench() 也用它确认应用由 workbenchAppOptions() 启动。
      source: MARKET_SOURCE,
    }),
    async assetResearch(kind, code) {
      const unit = kind === 'fund' ? '单位净值' : '收盘价';
      const [a, b, c] = sha(code);
      const reference = QUOTES.get(code)?.[0] ?? 1 + (a / 255) * 40;
      const result = seriesResearch(priceHistory(code, reference), unit, MARKET_SOURCE);
      const metrics = (kind === 'fund' ? [['参考申购费率', '0.15%']] : [['市盈率 TTM', `${round(9 + (b / 255) * 30, 1)} 倍`], ['市净率', `${round(1 + (c / 255) * 6, 2)} 倍`]]).map(
        ([label, value]) => ({ label, value, detail: '合成样例' }),
      );
      const amount = round(reference * 0.006, 4);
      return {
        ...result,
        as_of: result.as_of ?? seed.market.as_of,
        valuation: { status: kind === 'fund' ? '净值口径' : '每日指标', metrics, note: '合成样例仅用于界面验收，不代表任何真实估值。' },
        dividends: researchDividend(
          [-371, -96, 20].map((days) => ({ date: addDays(seed.market.as_of, days), amount })),
          result.as_of,
          '合成分红样例',
        ),
        sources: [MARKET_SOURCE],
        missing: ['估值分位计算口径', '分红公告原文'],
      };
    },
  };
}

// ---------------------------------------------------------------- 写入业务数据

// [类型, 标题, 日期, 时间, 备注, 已完成]
function agendaItems(dense, today) {
  const items = [
    ['event', '产品周会', today, '09:30', '3 号会议室；带上工作台改版的原型稿和上周遗留问题清单。'],
    ['event', '与设计团队评审工作台改版', today, '14:00', ''],
    ['todo', '整理第四季度预算表', today, null, '先核对采购部的供应商对账单，再汇总到年度预算模板。'],
    ['todo', '回复客户合同修改意见', today, null, '', true],
    ['todo', '预约年度体检', null, null, ''],
    ['todo', '提交 11 月差旅报销', addDays(today, -1), null, ''],
    ['event', '客户拜访：星屿工作台演示', addDays(today, 1), '10:00', ''],
  ];
  if (dense)
    items.push(
      ['event', '晨会：同步本周迭代排期', today, '08:30', ''],
      ['event', '数据口径对齐会', today, '11:00', '财务与运营一起确认「相对昨日」的统计口径。'],
      ['event', '一对一沟通：季度目标回顾', today, '16:30', ''],
      ['event', '线上课程：React 19 新特性', today, '19:30', ''],
      ['todo', '更新项目风险登记表', today, null, '', true],
      ['todo', '准备周五分享用的幻灯片', today, null, '主题是「工作台信息架构复盘」，控制在 15 页以内，先列大纲再补截图。'],
      ['todo', '续订域名与证书', addDays(today, -3), null, ''],
    );
  return items;
}

// [标题, 说明, 步骤]，步骤为 [标题, 状态]。
const GOALS = [
  ['完成星屿工作台 0.11 改版并上线', '整合日程、任务、邮件与资产提醒，桌面与手机保持同一套信息层级，并通过离线验收。', [
    ['梳理信息架构与需求', 'done'], ['完成线框图与视觉稿', 'done'], ['开发工作台与邮件页', 'active'],
    ['移动端底部导航适配', 'pending'], ['离线验收与发布', 'pending'],
  ]],
  ['通过注册会计师《财务成本管理》科目', '每天学习 1 小时，先过教材再刷近五年真题，考前完成两轮模拟。', [
    ['财务管理总论与基础', 'done'], ['财务报表分析与财务预测', 'active'], ['投资与营运资金管理', 'pending'], ['近五年真题训练', 'pending'],
  ]],
  ['半年内完成 10 千米跑步训练计划', '从每周三次慢跑开始，逐步加入间歇跑。', [
    ['建立每周三次的慢跑习惯', 'done'], ['单次跑量提升到 6 千米', 'active'], ['完成一次 10 千米测试跑', 'pending'],
  ]],
  ['搭建个人知识库并沉淀 50 篇笔记', '按项目、阅读与复盘三类整理笔记。', [
    ['选定工具与目录结构', 'done'], ['迁移已有笔记', 'done'], ['每周新增三篇笔记', 'active'],
  ]],
];
// [名称, 模板, 周期, 启用, 执行器]
const CYCLES = [
  ['每日日程与待办智能整理', 'agenda', 'daily', true, 'DPH'],
  ['每周研究与目标复盘', 'review', 'weekly', true, 'Pi'],
  ['季度目标复盘', 'custom', 'once', false, 'DPH'],
  ['每日工作区文件与变更清单', 'custom', 'daily', true, 'Pi'],
  ['每周预算与持仓核对', 'custom', 'weekly', false, 'DPH'],
  ['月度学习计划检查', 'custom', 'once', true, 'Pi'],
];
// agenda / review 沿用应用自带模板的提示词。
const CYCLE_PROMPTS = Object.assign(
  Object.fromEntries(cycleTemplates.map((template) => [template.id, template.prompt])),
  { custom: '按计划说明完成本期检查，列出结论、依据与需要本人决定的事项。只读检查，不修改文件，不发送外部消息。' },
);
// 关注雷达规则：[标题, 关键词, 来源]，命中稍后投递的新邮件通知。
const RADAR_RULES = [
  ['预算进度', ['预算'], 'mail'],
  ['审计与合规', ['审计', '合规'], 'all'],
];

// 启用中的计划至少排在两小时之后，避免验收期间被调度器派发到真实执行器。
function upcomingTimes(cadence) {
  const times = ['08:30', '12:00', '18:00', '21:30', '23:50'].filter(
    (time) =>
      briefingOccurrence({ cadence, time, timezone: TZ, date: shanghaiToday() }, Date.now(), 1).at -
        Date.now() >
      2 * HOUR,
  );
  return times.length >= 2 ? times : [...times, '23:50'];
}

// 经接口创建的 DPH 任务会立刻派发，其余验收任务直接写应用自己的台账（Pi 执行器）。
// steps 是依次的上报，状态从 queued 开始流转。
const TASKS = [
  { title: '整理本周待办并排出优先级', input: '按截止时间和重要程度排出一周待办的执行顺序。', steps: [] },
  { title: '起草客户回访邮件草稿', input: '根据上次会议纪要起草客户回访邮件，只生成草稿。', steps: [{ status: 'waiting_user', progress: 30, attention: '请确认回访对象：项目负责人，还是采购对接人？' }] },
  { title: '归档上季度会议纪要', input: '把上季度的会议纪要按项目归档并生成索引。', steps: [{ status: 'running', progress: 60, report: '已找到 12 份纪要，正在按项目归档。' }, { status: 'succeeded', progress: 100, report: '已归档 12 份会议纪要：产品 7 份、运营 3 份、财务 2 份。' }] },
  { title: '生成行业日报摘要', input: '读取订阅的行业资讯，生成今天的日报摘要。', steps: [{ status: 'running', progress: 20, report: '正在读取订阅源。' }, { status: 'failed', progress: 20, report: '订阅源暂时无法访问，本次未生成摘要；未重复执行。' }] },
];
const DENSE_TASKS = [
  { title: '核对第四季度预算表与对账单', input: '核对预算表与供应商对账单的金额差异。', steps: [] },
  { title: '生成本周学习计划', input: '根据考试目标和本周日程安排每天一小时的学习内容。', steps: [{ status: 'running', progress: 50, report: '正在按日程空档安排学习时段。' }, { status: 'succeeded', progress: 100, report: '已生成七天学习计划，共 7 小时。' }] },
  { title: '更新项目风险登记表', input: '把本周新识别的风险补充到项目风险登记表。', steps: [{ status: 'cancelled', progress: 0, report: '任务已由本人停止，未改动登记表。' }] },
];
// [标题, 指令]：经真实派发流程交给合成 DPH，写入工具步骤后保持进行中。
const DPH_TASKS = [
  ['汇总各项目周报进展', '把各项目本周的进展、风险和下周计划汇总成周报。'],
  ['整理会议纪要中的待办事项', '从最近四周的会议纪要里提取待办、负责人和截止时间。'],
];

// ---------------------------------------------------------------- 合成 DPH

const dphTransports = new Set();
// [工具名, 参数, 结果]；没有结果的工具保持运行中。
const DPH_STEPS = [
  ['agenda.list', { range: 'this-week' }, '本周共有 6 项日程，其中 2 项已逾期。'],
  ['goals.list', {}, '读取到 2 个进行中的目标，5 个步骤待完成。'],
  ['summarize_progress', { scope: 'this-week' }],
];

// 与 conversation-ui-browser.mjs 的合成 DPH 传输层等价：收到提示词时一次性写入步骤、不设定时器，
// 最后一步没有结果，任务因此保持进行中。绑定与续期只请求应用自己的软件工具入口（回环地址）。
function createDphTransport() {
  const sessions = new Map();
  const transport = {
    // 先用随机占位账号：seedWorkbench() 据此从 app.superagentDph.status() 认出属于该应用的传输层。
    ownerId: randomUUID(),
    // 应用地址由 seedWorkbench() 补上；软件工具入口只在回环地址上。
    baseUrl: '',
    target: { connectionId: randomUUID(), projectId: randomUUID(), projectName: '工作台验收 DPH 工作区', location: 'computer' },
    available: () => true,
    async create({ sessionId }) {
      sessions.set(sessionId, { records: [], renewed: 0, token: '', taskId: '', requestId: '' });
      return { sessionId };
    },
    async post(sessionId, command) {
      const { token, taskId, requestId } = sessions.get(sessionId);
      const response = await fetch(`${transport.baseUrl}/api/agent/dsh/app-access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ taskId, sessionId, requestId, command }),
      });
      if (!response.ok) throw new Error(`合成 DPH 软件工具请求返回 ${response.status}`);
      return response.json();
    },
    async bindAppTools(sessionId, { token, taskId, requestId, nonce }) {
      Object.assign(sessions.get(sessionId), { token, taskId, requestId });
      return transport.post(sessionId, { action: 'bind', nonce });
    },
    async prompt({ sessionId, promptId, text }) {
      const { records } = sessions.get(sessionId);
      const emit = (type, data) => records.push({ type: 'event', event: { type, seq: records.length, time: Date.now(), data } });
      emit('turn/start', { turn: 1, usage: { inputTokens: 386, outputTokens: 42 } });
      emit('user/message', { turn: 1, source: { kind: 'user', rpcId: promptId }, content: [{ type: 'text', text }] });
      for (const [index, [name, args, output]] of DPH_STEPS.entries()) {
        const step = index + 1, callId = `step-${step}`;
        emit('tool/call', { turn: 1, step, callId, name, arguments: JSON.stringify(args) });
        if (output)
          emit('tool/result', { turn: 1, step, message: { source: { callId }, isError: false, content: [{ type: 'text', text: output }] } });
      }
      return { accepted: true };
    },
    async read(sessionId) {
      const session = sessions.get(sessionId);
      // 软件工具授权 16 分钟到期后应用会停掉任务：读取记录时顺带发一次只读的 catalog 调用续期。
      if (session.token && Date.now() - session.renewed > 10 * MINUTE) {
        session.renewed = Date.now();
        await transport.post(sessionId, { action: 'catalog' }).catch(() => {});
      }
      return { sessionId, records: session.records, passive: { running: true, pendingInput: [] }, interactions: [] };
    },
    async cancel(sessionId) {
      const { records } = sessions.get(sessionId);
      records.push({ type: 'event', event: { type: 'turn/end', seq: records.length, time: Date.now(), data: { turn: 1, reason: { kind: 'aborted' } } } });
      return { accepted: true };
    },
    open: () => ({ ok: true }),
  };
  dphTransports.add(transport);
  return transport;
}

// 与网页端 data.ts 的 api() 一致：会话令牌放在 Authorization 头，请求体为 JSON。
async function request(server, token, method, path, body) {
  const response = await fetch(`${server.replace(/\/$/, '')}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} /api${path} 返回 ${response.status}：${text.slice(0, 300)}`);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`${method} /api${path} 返回了非 JSON 内容：${text.slice(0, 120)}`);
  }
}

const mailboxes = new Set();

export function workbenchAppOptions({ dense = false } = {}) {
  const box = buildMailbox(dense);
  mailboxes.add(box);
  return {
    mail: { imapFactory: () => fakeImapClient(box), smtpFactory: fakeSmtp, now: Date.now },
    investmentConfig: { service: investmentService() },
    superagentDphTransport: createDphTransport(),
    // 入口地址只用于启用绑定校验，不含端口；传输层实际请求的是 seedWorkbench() 传入的应用地址。
    superagentDphEndpoint: 'http://127.0.0.1/api/agent/dsh/app-access',
    // 与 shell-ui-browser.mjs 相同的合成 Pi：不联网，只返回确定性内容。
    piConfig: {
      url: 'http://workbench-fixture-pi',
      token: `synthetic-${randomBytes(16).toString('hex')}`,
      fetch: async (url) => {
        const path = new URL(url).pathname;
        if (path === '/schedules/pending') return Response.json({ runs: [] });
        if (path === '/projects')
          return Response.json({ projects: [{ id: 'workbench-fixture', name: '工作台验收项目', readOnly: false }] });
        if (path === '/sessions/context')
          return Response.json({ model: 'synthetic-fixture-model', contextWindow: 128000 });
        return Response.json({ ok: true });
      },
    },
    aiConfig: { apiKey: '', model: 'synthetic-workbench-fixture' },
    // 周期计划停在未到期的时刻；调度器关闭后，验收期间不会向 Pi 或 DPH 派发任务。
    startPersonalSchedules: false,
    startSuperagentDph: false,
    startBriefings: false,
    startInvestmentScheduler: false,
    notifications: { start: false },
    dshRemote: { enabled: false, chatEnabled: false },
  };
}

export async function seedWorkbench({ app, server, account, dense = false, today = shanghaiToday() } = {}) {
  const token = account?.token;
  if (!token) throw new Error('seedWorkbench 需要 bootstrap 响应里的登录态 token。');
  const call = (method, path, body) => request(server, token, method, path, body);
  const post = (path, body) => call('POST', path, body);
  // app 必须用 workbenchAppOptions() 启动：默认的投资服务会联网取行情，保存邮箱还会连真实的 IMAP 服务器。
  // 写入前先读一次 methodology（两种服务都不会为此联网），确认返回值带有合成来源标记。
  const ready = await call('GET', '/investment/methodology').then(
    (data) => data.source === MARKET_SOURCE,
    () => false,
  );
  if (!ready)
    throw new Error('这个应用不是用 workbenchAppOptions() 启动的，seedWorkbench() 已中止，未写入任何数据。');

  const agenda = agendaItems(dense, today);
  for (const [kind, title, date, time, notes, done] of agenda) {
    const { item } = await post('/superagent/agenda', { id: randomUUID(), kind, title, date, time, notes });
    if (done) await call('PATCH', `/superagent/agenda/${item.id}`, { revision: item.revision, done: true });
  }

  const goals = GOALS.slice(0, dense ? 4 : 2);
  for (const [title, description, steps] of goals)
    await post('/goals', {
      id: randomUUID(),
      title,
      description,
      steps: steps.map(([name, status]) => ({ id: randomUUID(), title: name, status })),
    });

  const cycles = CYCLES.slice(0, dense ? 6 : 3);
  const daily = upcomingTimes('daily');
  for (const [index, [name, template, cadence, enabled, runtime]] of cycles.entries()) {
    await post('/superagent/cycles', {
      id: randomUUID(),
      name,
      template,
      prompt: CYCLE_PROMPTS[template],
      cadence,
      date: cadence === 'once' ? addDays(today, enabled ? 5 : 12) : null,
      // 每周计划分别落在两天后与四天后（周一为 1），保证排在验收之后。
      weekday: cadence === 'weekly' ? (((new Date(`${today}T00:00:00Z`).getUTCDay() + (index % 2 ? 4 : 2)) % 7) || 7) : 1,
      time: cadence === 'daily' ? daily[index % daily.length] : cadence === 'once' ? '10:00' : '18:00',
      timezone: TZ,
      target: { kind: 'server', runtime, projectId: null },
      goalId: null,
      conversationId: null,
      enabled,
      historyCount: 3,
    });
  }

  const rows = holdingRows(dense);
  for (const row of rows) {
    const priced = row.current_price !== null && row.state !== 'stale';
    await post('/investment/holdings', {
      asset_type: row.asset_type,
      symbol: row.symbol,
      name: row.name,
      quantity: row.quantity,
      cost_basis: row.cost_basis,
      current_price: row.current_price,
      currency: 'CNY',
      price_as_of: priced ? new Date().toISOString() : null,
      source: 'manual',
    });
  }
  // 经真实的刷新接口补上前收盘；不在合成行情表里的持仓保持「待补价格 / 待刷新」。
  await post('/investment/holdings/refresh', {});
  await post('/investment/schedules', { kind: 'quotes', interval_minutes: 240, enabled: true });
  if (dense)
    await post('/investment/schedules', { kind: 'recommendations', interval_minutes: 1440, enabled: false });

  // 保存账号后读一次收件箱，既建立新邮件基线，也由返回的 UIDVALIDITY 认出这个应用对应的内存邮箱。
  await post('/mail/account', { provider: 'qq', address: SELF.address, appPassword: randomBytes(18).toString('hex') });
  const list = '/mail/messages?mailbox=INBOX&limit=8';
  const { uidValidity } = await call('GET', list);
  const box = [...mailboxes].find((item) => String(item.uidValidity) === uidValidity);
  if (!box)
    throw new Error('这个应用不是用 workbenchAppOptions() 启动的，seedWorkbench() 无法投递合成邮件。');
  // 关注雷达只扫描规则创建之后产生的通知：先建规则，再投递新邮件；下一次读取会经真实的邮件模块
  // 发出「收到新邮件」通知，最后手动扫描。
  for (const [title, keywords, source] of RADAR_RULES)
    await post('/focus-radar/rules', { id: randomUUID(), title, keywords, source });
  box.deliver();
  await call('GET', `${list}&refresh=1`);
  await post('/focus-radar/scan', {});
  const radar = (await call('GET', '/focus-radar/unread')).unreadCount;

  // 每个应用有自己的传输层：用占位账号从应用的状态接口认出它，再换成合成账号和应用地址。
  const transport = [...dphTransports].find((item) => app.superagentDph?.status(item.ownerId).configured);
  if (!transport) throw new Error('这个应用没有合成 DPH 传输层，seedWorkbench() 无法创建 DPH 任务。');
  Object.assign(transport, { ownerId: account.user.id, baseUrl: server.replace(/\/$/, '') });
  const dphTasks = DPH_TASKS.slice(0, dense ? 2 : 1);
  for (const [title, input] of dphTasks) {
    const { task } = await post('/superagent/tasks', { id: randomUUID(), title, input, runtime: 'DPH' });
    // 派发在后台完成：等传输层写入步骤、任务进入进行中再继续。
    for (let attempt = 0; ; attempt++) {
      const result = await call('GET', `/superagent/dph/tasks/${task.id}`);
      if (result.execution.tools?.some((tool) => tool.status === 'running')) break;
      if (!['queued', 'running'].includes(result.task.status) || attempt >= 50)
        throw new Error(`DPH 任务「${title}」没有进入进行中：${JSON.stringify(result.task)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const tasks = dense ? [...TASKS, ...DENSE_TASKS] : TASKS;
  const ledger = createSuperAgent(app.store.db);
  for (const task of tasks) {
    const id = randomUUID();
    ledger.create(account.user.id, { id, title: task.title, input: task.input, runtime: 'Pi' });
    task.steps.forEach((step, index) => ledger.report(account.user.id, id, { revision: index + 1, ...step }));
  }

  return {
    agenda: agenda.length,
    goals: goals.length,
    cycles: cycles.length,
    holdings: rows.length,
    mail: box.inbox,
    superagent: tasks.length + dphTasks.length,
    radar,
  };
}
