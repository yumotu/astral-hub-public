import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail } from './accounts.mjs';
import { noticeSchema } from './notifications.mjs';

const uuid = z.string().uuid();
const titleSchema = z.string().trim().min(1).max(80);
const keywordsSchema = z.array(z.string().trim().min(1).max(60)).min(1).max(12);
const sourceSchema = z.enum(['all', 'mail', 'assistant']);
export const focusRadarCreateRuleSchema = z
  .object({ id: uuid, title: titleSchema, keywords: keywordsSchema, source: sourceSchema })
  .strict();
export const focusRadarUpdateRuleSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    title: titleSchema.optional(),
    keywords: keywordsSchema.optional(),
    source: sourceSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 1, '请至少修改一个规则字段。');
export const focusRadarUpdateItemSchema = z
  .object({ read: z.boolean().optional(), saved: z.boolean().optional() })
  .strict()
  .refine((value) => Object.keys(value).length > 0, '请至少修改一个关注动态字段。');

const empty = z.object({}).strict();
const maxRules = 32;
const maxNoticesPerRule = 100;
const workerRulesPerTick = 32;
const maxVisibleItems = 160;
const maxSavedItems = 80;
const maxUnreadItems = 80;
const assistantKinds = new Set(['completed', 'error', 'input', 'briefing']);
const normalize = (text) => text.normalize('NFKC').toLowerCase();

function uniqueKeywords(keywords) {
  return [...new Map(keywords.map((keyword) => [normalize(keyword), keyword])).values()];
}

function noticeDetails(payload) {
  try {
    const parsed = noticeSchema.safeParse(JSON.parse(payload));
    if (parsed.success) return parsed.data;
  } catch {
    // Older or damaged notifications are skipped when the cursor advances.
  }
  return null;
}

function itemTarget(notice, source) {
  if (source === 'mail') return notice.target?.type === 'mail' ? notice.target : null;
  if (notice.target?.type === 'superagent-briefing' || notice.target?.type === 'superagent-cycle') return notice.target;
  if (!notice.conversationId) return null;
  return {
    type: 'assistant',
    conversationId: notice.conversationId,
    ...(notice.taskId ? { taskId: notice.taskId } : {}),
  };
}

function itemContent(notice, source) {
  if (source === 'mail' && notice.title === '收到新邮件') {
    const separator = notice.body.lastIndexOf(' · ');
    if (separator > 0) {
      return {
        title: Array.from(notice.body.slice(0, separator)).slice(0, 120).join(''),
        summary: Array.from(notice.body.slice(separator + 3)).slice(0, 360).join(''),
      };
    }
  }
  return { title: notice.title, summary: Array.from(notice.body).slice(0, 360).join('') };
}

function publicRule(row) {
  return {
    id: row.id,
    title: row.title,
    keywords: JSON.parse(row.keywords),
    source: row.source,
    enabled: Boolean(row.enabled),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastCheckedAt: row.last_checked_at === null ? null : new Date(row.last_checked_at).toISOString(),
  };
}

function publicItem(row) {
  return {
    id: row.id,
    ruleId: row.rule_id,
    ruleTitle: row.rule_title,
    source: row.source,
    title: row.title,
    summary: row.summary,
    noticeId: row.notice_id,
    observedAt: row.observed_at,
    readAt: row.read_at,
    savedAt: row.saved_at,
    matchedKeyword: row.matched_keyword,
    target: row.target ? JSON.parse(row.target) : null,
  };
}

export function createFocusRadar(db, { now = Date.now, start = true, intervalMs = 15_000 } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS focus_radar_rules(
    owner TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,keywords TEXT NOT NULL,
    source TEXT NOT NULL,enabled INTEGER NOT NULL,revision INTEGER NOT NULL,
    cursor INTEGER NOT NULL,last_checked_at INTEGER,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
    PRIMARY KEY(owner,id));
    CREATE INDEX IF NOT EXISTS focus_radar_worker ON focus_radar_rules(enabled,last_checked_at,owner,id);
    CREATE TABLE IF NOT EXISTS focus_radar_items(
      owner TEXT NOT NULL,id TEXT NOT NULL,rule_id TEXT NOT NULL,notice_id TEXT NOT NULL,
      notice_seq INTEGER NOT NULL,source TEXT NOT NULL,title TEXT NOT NULL,summary TEXT NOT NULL,
      matched_keyword TEXT NOT NULL,target TEXT,observed_at TEXT NOT NULL,read_at TEXT,saved_at TEXT,
      PRIMARY KEY(owner,id),UNIQUE(owner,rule_id,notice_id),
      FOREIGN KEY(owner,rule_id) REFERENCES focus_radar_rules(owner,id));
    CREATE INDEX IF NOT EXISTS focus_radar_items_latest ON focus_radar_items(owner,notice_seq DESC,id);
    CREATE INDEX IF NOT EXISTS focus_radar_items_saved ON focus_radar_items(owner,saved_at DESC,id) WHERE saved_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS focus_radar_items_unread ON focus_radar_items(owner,notice_seq DESC,id) WHERE read_at IS NULL;`);

  const rulesFor = db.prepare('SELECT * FROM focus_radar_rules WHERE owner=? ORDER BY created_at DESC,id');
  const ruleFor = db.prepare('SELECT * FROM focus_radar_rules WHERE owner=? AND id=?');
  const recentFor = db.prepare(`SELECT i.*,r.title AS rule_title FROM focus_radar_items i
    JOIN focus_radar_rules r ON r.owner=i.owner AND r.id=i.rule_id
    WHERE i.owner=? ORDER BY i.notice_seq DESC,i.id LIMIT ?`);
  const savedFor = db.prepare(`SELECT i.*,r.title AS rule_title FROM focus_radar_items i
    JOIN focus_radar_rules r ON r.owner=i.owner AND r.id=i.rule_id
    WHERE i.owner=? AND i.saved_at IS NOT NULL ORDER BY i.saved_at DESC,i.id LIMIT ?`);
  const unreadFor = db.prepare(`SELECT i.*,r.title AS rule_title FROM focus_radar_items i
    JOIN focus_radar_rules r ON r.owner=i.owner AND r.id=i.rule_id
    WHERE i.owner=? AND i.read_at IS NULL ORDER BY i.notice_seq DESC,i.id LIMIT ?`);
  const itemFor = db.prepare(`SELECT i.*,r.title AS rule_title FROM focus_radar_items i
    JOIN focus_radar_rules r ON r.owner=i.owner AND r.id=i.rule_id WHERE i.owner=? AND i.id=?`);
  const countUnreadFor = db.prepare('SELECT COUNT(*) AS count FROM focus_radar_items WHERE owner=? AND read_at IS NULL');
  const latestNotice = db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM app_notifications WHERE owner=?');
  const newNotices = db.prepare(`SELECT seq,id,payload,created_at FROM app_notifications
    WHERE owner=? AND seq>? ORDER BY seq LIMIT ?`);
  const nextRules = db.prepare(`SELECT r.* FROM focus_radar_rules r WHERE r.enabled=1 AND EXISTS
    (SELECT 1 FROM app_notifications n WHERE n.owner=r.owner AND n.seq>r.cursor)
    ORDER BY r.last_checked_at,r.owner,r.id LIMIT ?`);
  const insertRule = db.prepare(`INSERT INTO focus_radar_rules
    (owner,id,title,keywords,source,enabled,revision,cursor,last_checked_at,created_at,updated_at)
    VALUES(?,?,?,?,?,1,0,?,NULL,?,?)`);
  const writeRule = db.prepare(`UPDATE focus_radar_rules SET title=?,keywords=?,source=?,enabled=?,
    revision=revision+1,cursor=?,last_checked_at=?,updated_at=? WHERE owner=? AND id=? AND revision=?`);
  const writeItem = db.prepare('UPDATE focus_radar_items SET read_at=?,saved_at=? WHERE owner=? AND id=?');
  const insertItem = db.prepare(`INSERT INTO focus_radar_items
    (owner,id,rule_id,notice_id,notice_seq,source,title,summary,matched_keyword,target,observed_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,rule_id,notice_id) DO NOTHING`);
  const advance = db.prepare('UPDATE focus_radar_rules SET cursor=?,last_checked_at=? WHERE owner=? AND id=?');
  const rates = new Map();

  function limit(owner, category, max) {
    const key = owner + ':' + category;
    const at = now();
    let current = rates.get(key);
    if (!current || current.until <= at) {
      current = { count: 0, until: at + 60_000 };
      rates.set(key, current);
    }
    if (++current.count > max) throw fail(429, '关注雷达请求较多，请稍后再试。');
    if (rates.size > 2000) {
      for (const [id, entry] of rates) if (entry.until <= at) rates.delete(id);
    }
  }

  function transaction(run) {
    db.exec('SAVEPOINT focus_radar');
    try {
      const result = run();
      db.exec('RELEASE focus_radar');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO focus_radar; RELEASE focus_radar');
      throw error;
    }
  }

  function snapshot(owner) {
    const rows = new Map(
      [...recentFor.all(owner, maxVisibleItems), ...savedFor.all(owner, maxSavedItems), ...unreadFor.all(owner, maxUnreadItems)]
        .map((row) => [row.id, row]),
    );
    return {
      rules: rulesFor.all(owner).map(publicRule),
      items: [...rows.values()].sort((a, b) => b.notice_seq - a.notice_seq || a.id.localeCompare(b.id)).map(publicItem),
    };
  }

  function unreadCount(owner) {
    return countUnreadFor.get(owner).count;
  }

  function createRule(owner, input) {
    const rule = focusRadarCreateRuleSchema.parse(input);
    const keywords = JSON.stringify(uniqueKeywords(rule.keywords));
    return transaction(() => {
      const existing = ruleFor.get(owner, rule.id);
      if (existing) {
        if (existing.title === rule.title && existing.keywords === keywords && existing.source === rule.source)
          return publicRule(existing);
        throw fail(409, '规则编号已用于其他关注规则。');
      }
      if (rulesFor.all(owner).length >= maxRules) throw fail(409, '每个账号最多可建立 32 条关注规则。');
      const at = new Date(now()).toISOString();
      insertRule.run(owner, rule.id, rule.title, keywords, rule.source, latestNotice.get(owner).seq, at, at);
      return publicRule(ruleFor.get(owner, rule.id));
    });
  }

  function updateRule(owner, rawId, input) {
    const id = uuid.parse(rawId);
    const patch = focusRadarUpdateRuleSchema.parse(input);
    return transaction(() => {
      const row = ruleFor.get(owner, id);
      if (!row) throw fail(404, '关注规则不存在。');
      if (row.revision !== patch.revision) throw fail(409, '此规则已更新，请重新载入后修改。');
      const title = patch.title ?? row.title;
      const keywords = patch.keywords ? JSON.stringify(uniqueKeywords(patch.keywords)) : row.keywords;
      const source = patch.source ?? row.source;
      const enabled = Number(patch.enabled ?? Boolean(row.enabled));
      if (title === row.title && keywords === row.keywords && source === row.source && enabled === row.enabled)
        return publicRule(row);
      const changesMatch = keywords !== row.keywords || source !== row.source || enabled !== row.enabled;
      const cursor = changesMatch ? latestNotice.get(owner).seq : row.cursor;
      const newCheck = changesMatch ? null : row.last_checked_at;
      const updated = writeRule.run(title, keywords, source, enabled, cursor, newCheck, new Date(now()).toISOString(), owner, id, patch.revision);
      if (!updated.changes) throw fail(409, '此规则已更新，请重新载入后修改。');
      return publicRule(ruleFor.get(owner, id));
    });
  }

  function updateItem(owner, rawId, input) {
    const id = uuid.parse(rawId);
    const patch = focusRadarUpdateItemSchema.parse(input);
    return transaction(() => {
      const row = itemFor.get(owner, id);
      if (!row) throw fail(404, '关注动态不存在。');
      const at = new Date(now()).toISOString();
      const readAt = patch.read === undefined ? row.read_at : patch.read ? row.read_at ?? at : null;
      const savedAt = patch.saved === undefined ? row.saved_at : patch.saved ? row.saved_at ?? at : null;
      if (readAt !== row.read_at || savedAt !== row.saved_at) writeItem.run(readAt, savedAt, owner, id);
      return publicItem({ ...row, read_at: readAt, saved_at: savedAt });
    });
  }

  function scanRule(rule, at) {
    const keywords = JSON.parse(rule.keywords).map((keyword) => [keyword, normalize(keyword)]);
    const notices = newNotices.all(rule.owner, rule.cursor, maxNoticesPerRule);
    for (const row of notices) {
      const notice = noticeDetails(row.payload);
      const source = notice?.kind === 'mail' ? 'mail' : assistantKinds.has(notice?.kind) ? 'assistant' : null;
      if (!source || (rule.source !== 'all' && rule.source !== source)) continue;
      const title = normalize(notice.title), body = normalize(notice.body);
      const match = keywords.find(([, key]) => title.includes(key) || body.includes(key));
      if (!match) continue;
      const target = itemTarget(notice, source);
      const { title: itemTitle, summary } = itemContent(notice, source);
      insertItem.run(
        rule.owner, randomUUID(), rule.id, row.id, row.seq, source, itemTitle, summary,
        match[0], target ? JSON.stringify(target) : null, row.created_at,
      );
    }
    advance.run(notices.at(-1)?.seq ?? rule.cursor, at, rule.owner, rule.id);
  }

  function scan(owner) {
    limit(owner, 'scan', 12);
    return transaction(() => {
      const at = now();
      for (const rule of rulesFor.all(owner)) if (rule.enabled) scanRule(rule, at);
      return snapshot(owner);
    });
  }

  function scanDue() {
    transaction(() => {
      const at = now();
      for (const rule of nextRules.all(workerRulesPerTick)) scanRule(rule, at);
    });
  }

  const timer = start ? setInterval(() => {
    try { scanDue(); } catch (error) {
      console.warn('关注雷达后台扫描暂时无法完成。', error?.code || error?.name || '');
    }
  }, intervalMs) : null;
  timer?.unref();

  async function handle(req, url, json, actor, body) {
    const path = url.pathname;
    if (path !== '/api/focus-radar' && !path.startsWith('/api/focus-radar/')) return false;
    if (!actor?.id) throw fail(401, '请登录独立账号后使用关注雷达。');
    const owner = actor.id;
    const read = () => body(req, { maxBytes: 8192 });
    limit(owner, req.method === 'GET' ? 'read' : 'write', req.method === 'GET' ? 180 : 60);
    if (path === '/api/focus-radar' && req.method === 'GET') json(200, snapshot(owner));
    else if (path === '/api/focus-radar/unread' && req.method === 'GET') json(200, { unreadCount: unreadCount(owner) });
    else if (path === '/api/focus-radar/rules' && req.method === 'POST') json(201, { rule: createRule(owner, await read()) });
    else if (path === '/api/focus-radar/scan' && req.method === 'POST') {
      empty.parse(await read());
      json(200, scan(owner));
    } else {
      const rule = path.match(/^\/api\/focus-radar\/rules\/([^/]+)$/);
      const item = path.match(/^\/api\/focus-radar\/items\/([^/]+)$/);
      if (rule && req.method === 'PATCH') json(200, { rule: updateRule(owner, rule[1], await read()) });
      else if (item && req.method === 'PATCH') json(200, { item: updateItem(owner, item[1], await read()) });
      else throw fail(404, '关注雷达接口不存在。');
    }
    return true;
  }

  return {
    snapshot, scan, unreadCount, createRule, updateRule, updateItem, handle,
    close() { clearInterval(timer); },
  };
}
