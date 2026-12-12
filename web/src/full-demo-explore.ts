import type {
  Conversation,
  ExploreSnapshot,
  Highlight,
  MindNode,
  Relation,
} from './explore/explore-types.ts';

type Body = Record<string, unknown>;

const prefix = '/api/explore';
const uuid =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/i;
const relations: Relation[] = ['root', 'child', 'divergent', 'branch'];
const sourceLimit = 24_000;
const questionLimit = 8_000;
const titleLimit = 120;
const formatError = '探索请求格式不正确。';
const missingError = '探索条目不存在。';

class DemoExploreError extends Error {
  constructor(readonlyStatus: number, message: string) {
    super(message);
    this.status = readonlyStatus;
  }

  readonly status: number;
}

function fail(status: number, message = formatError): never {
  throw new DemoExploreError(status, message);
}

function locationInSource(
  offset: unknown,
  source: Conversation | null,
  messageId: string | null,
  quote: string | null,
) {
  if (offset === undefined) return {};
  const message = messageId && source?.messages.find((item) => item.id === messageId);
  const text = message ? message.text : source?.importText;
  const rendered =
    message && message.role === 'user' ? text : text?.replace(/\[\[([^\[\]\r\n]+)\]\]/gu, '$1');
  if (
    typeof offset !== 'number' ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    !quote ||
    !rendered?.startsWith(quote, offset)
  )
    fail(400, '选区与来源不符，请重新选择。');
  return { sourceOffset: offset };
}

function fields(body: Body, ...allowed: string[]) {
  if (Object.keys(body).some((key) => !allowed.includes(key))) fail(400);
}

function raw(value: unknown, limit: number): string {
  if (typeof value !== 'string') fail(400);
  if (value.length > limit && Array.from(value).length > limit) fail(413, '内容超出长度限制。');
  if (!value.trim() || /[\uD800-\uDFFF]/u.test(value)) fail(400);
  return value;
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400);
  return value;
}

function optionalId(value: unknown): string | null {
  return value == null ? null : id(value);
}

function find<T extends { id: string }>(items: T[], key: string): T {
  const item = items.find(({ id }) => id === key);
  if (!item) fail(404, missingError);
  return item;
}

function idForFixture(index: number) {
  return `e0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function initialSnapshot(): ExploreSnapshot {
  const start = Date.now();
  const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
  const root: Conversation = {
    id: idForFixture(1),
    relation: 'root',
    parentId: null,
    sourceConversationId: null,
    sourceMessageId: null,
    title: '黑洞与弯曲时空',
    anchor: null,
    importText: null,
    createdAt: at(-120),
    updatedAt: at(-119),
    messages: [
      { id: idForFixture(3), role: 'user', text: '为什么连光都逃不出黑洞？', createdAt: at(-120) },
      {
        id: idForFixture(4),
        role: 'assistant',
        text: '在广义相对论中，引力并不是牛顿所说的“超距拉力”，而是质量导致的[[弯曲时空]]。黑洞把这种弯曲推向了极致：一旦越过[[事件视界]]，所有可能的时空路径都指向内部，哪怕是光也只能沿着[[测地线]]向中心坠落。',
        createdAt: at(-119),
      },
    ],
  };
  const child: Conversation = {
    id: idForFixture(2),
    relation: 'child',
    parentId: root.id,
    sourceConversationId: root.id,
    sourceMessageId: idForFixture(4),
    title: '弯曲时空',
    anchor: '弯曲时空',
    importText: null,
    createdAt: at(-45),
    updatedAt: at(-44),
    messages: [
      ...root.messages,
      {
        id: idForFixture(5),
        role: 'user',
        text: '请解释「弯曲时空」的核心含义，以及它和「黑洞与弯曲时空」的关系。',
        createdAt: at(-45),
      },
      {
        id: idForFixture(6),
        role: 'assistant',
        text: '结合你的思维宇宙锚点「惯性」：把空间想象成一张绷紧的弹性薄膜，大质量天体会把薄膜压出深坑。周围物体看似被拉过去，其实是在弯曲表面上沿着[[测地线]]做最省力的自由滑行。你可以划选任意句子打开自定义提问子卡。',
        createdAt: at(-44),
      },
    ],
  };
  const topics = [
    ['惯性', '物体不受外力时保持原运动状态，在广义相对论中对应沿弯曲时空自由滑行。'],
    ['熵增原理', '孤立系统总是自发走向无序度更高的宏观态，决定了热力学时间箭头。'],
    ['注意力机制', '根据当前查询动态分配上下文词元权重，像聚光灯一样聚焦关键依赖。'],
  ];
  const highlights: Highlight[] = topics.map(([label, explanation], index) => ({
    id: idForFixture(10 + index),
    conversationId: root.id,
    messageId: null,
    quote: `${label}：${explanation}`,
    status: 'digested',
    revision: 0,
    createdAt: at(-108 + index),
  }));
  const mindNodes = topics.map(([label, explanation], index) => ({
    id: idForFixture(20 + index),
    highlightId: highlights[index].id,
    label,
    explanation,
    createdAt: at(-100 + index),
  }));
  highlights.push({
    id: idForFixture(13),
    conversationId: root.id,
    messageId: idForFixture(4),
    quote: '一旦越过事件视界，所有可能的时空路径都指向内部',
    status: 'pending',
    revision: 0,
    createdAt: at(-40),
  });
  return { conversations: [child, root], highlights, mindNodes };
}

function keywords(text: string) {
  const tokens = new Set<string>();
  const words =
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/\p{Script=Han}+|[a-z0-9]{2,}/gu) ?? [];
  for (const word of words) {
    if (!/^\p{Script=Han}/u.test(word)) {
      if (!['the', 'and', 'for', 'with', 'what', 'how', 'why'].includes(word)) tokens.add(word);
      continue;
    }
    for (let i = 1; i < word.length; i++) tokens.add(word.slice(i - 1, i + 1));
  }
  return tokens;
}

function overlap(query: Set<string>, text: string) {
  return [...keywords(text)].filter((word) => query.has(word)).length;
}

function relevantNodes(nodes: MindNode[], text: string) {
  const query = keywords(text);
  return nodes
    .map((node) => ({
      node,
      score: overlap(query, node.label) * 4 + overlap(query, node.explanation),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ node }) => node);
}

function checkExplanation(explanation: string, quote: string) {
  const compact = (value: string) =>
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '');
  const candidate = compact(explanation);
  const source = compact(quote);
  if (candidate.length < 12 || new Set(candidate).size < 6) {
    return '请用自己的话多说一句，说明这个概念为什么成立，或给出一个例子。';
  }
  if (source.includes(candidate) || (source.length >= 12 && candidate.includes(source))) {
    return '这段与原文太接近。请换个说法，讲清楚它的含义。';
  }
  if (
    overlap(keywords(quote), explanation) === 0 &&
    !/因为|所以|就像|相当于|这意味着|例如|比如|because|for example|which means/iu.test(explanation)
  ) {
    return '请把复述和摘录的核心概念联系起来，补上一个原因或例子。';
  }
  return null;
}

export function createDemoExplore(): (
  path: string,
  method: string,
  body: Body,
  url: URL,
  key: string | null,
) => Response | undefined {
  const state = initialSnapshot();
  const now = () => new Date().toISOString();
  const nextRevision = (previous: string) =>
    new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
  const creates = new Map<string, { id: string; input: string }>();
  const excerpts = new Map<string, { id: string; input: string }>();
  const chats = new Map<string, { id: string; text: string; anchorIds: string[] }>();

  function createConversation(body: Body, key: string | null) {
    fields(
      body,
      'relation',
      'title',
      'sourceConversationId',
      'sourceMessageId',
      'anchor',
      'sourceOffset',
      'importText',
      'mindNodeId',
    );
    const { relation } = body as { relation: Relation };
    if (!relations.includes(relation)) fail(400);
    const sourceId = optionalId(body.sourceConversationId);
    const messageId = optionalId(body.sourceMessageId);
    const nodeId = optionalId(body.mindNodeId);
    const title = body.title === undefined ? undefined : raw(body.title, titleLimit);
    const anchor = body.anchor == null ? null : raw(body.anchor, sourceLimit);
    const importText = body.importText == null ? null : raw(body.importText, sourceLimit);
    const input = JSON.stringify([
      relation,
      sourceId,
      messageId,
      nodeId,
      title,
      anchor,
      body.sourceOffset,
      importText,
    ]);
    const prior = key && creates.get(key);
    if (prior) {
      const conversation = find(state.conversations, prior.id);
      if (prior.input !== input) fail(409, '此幂等键已用于其他请求。');
      return Response.json({ conversation });
    }
    if (state.conversations.length >= 96) fail(409, '探索卡片已达上限。');
    if (relation === 'root' ? sourceId || messageId : !sourceId) {
      fail(400, '所选卡片关系需要有效的来源。');
    }
    const node = nodeId ? find(state.mindNodes, nodeId) : null;
    const source = sourceId ? find(state.conversations, sourceId) : null;
    let messages = source?.messages.slice() ?? [];
    if (messageId) {
      const index = messages.findIndex((message) => message.id === messageId);
      if (index < 0) fail(404, '来源消息不属于所选卡片。');
      if (relation === 'branch' && messages[index].role !== 'assistant') {
        fail(400, '分支须从一条助手回复创建。');
      }
      messages = messages.slice(0, index + 1);
    } else if (relation === 'branch') {
      fail(400, '分支须选择一条助手回复。');
    }
    const stamp = now();
    const conversation: Conversation = {
      id: crypto.randomUUID(),
      relation,
      parentId: (relation === 'divergent' ? source?.parentId : source?.id) ?? null,
      sourceConversationId: sourceId,
      sourceMessageId: messageId,
      title: title ?? node?.label ?? '新探索',
      anchor: anchor ?? node?.label ?? null,
      ...locationInSource(body.sourceOffset, source, messageId, anchor),
      importText,
      messages,
      createdAt: stamp,
      updatedAt: stamp,
    };
    state.conversations.unshift(conversation);
    if (key) creates.set(key, { id: conversation.id, input });
    return Response.json({ conversation }, { status: 201 });
  }

  function createHighlight(body: Body, key: string | null) {
    fields(body, 'conversationId', 'messageId', 'quote', 'sourceOffset');
    const conversationId = id(body.conversationId);
    const messageId = optionalId(body.messageId);
    const quote = raw(body.quote, sourceLimit);
    const input = JSON.stringify([conversationId, messageId, quote, body.sourceOffset]);
    const prior = key && excerpts.get(key);
    if (prior) {
      const highlight = find(state.highlights, prior.id);
      if (prior.input !== input) fail(409, '此幂等键已用于其他请求。');
      return Response.json({ highlight });
    }
    if (state.highlights.length >= 256) fail(409, '探索摘录已达上限。');
    const conversation = find(state.conversations, conversationId);
    if (messageId && !conversation.messages.some(({ id }) => id === messageId)) {
      fail(404, '摘录消息不属于所选卡片。');
    }
    const highlight: Highlight = {
      id: crypto.randomUUID(),
      conversationId,
      messageId,
      quote,
      ...locationInSource(body.sourceOffset, conversation, messageId, quote),
      status: 'pending',
      revision: 0,
      createdAt: now(),
    };
    state.highlights.push(highlight);
    if (key) excerpts.set(key, { id: highlight.id, input });
    return Response.json({ highlight }, { status: 201 });
  }

  function chat(body: Body, key: string | null) {
    fields(body, 'conversationId', 'text', 'byok');
    const conversationId = id(body.conversationId);
    const text = raw(body.text, questionLimit);
    if (body.byok !== undefined) fail(400, '演示模式仅使用本地仿真模型。');
    const prior = key && chats.get(key);
    if (prior && (prior.id !== conversationId || prior.text !== text))
      fail(409, '此幂等键已用于其他请求。');
    const conversation = find(state.conversations, conversationId);
    if (prior) return Response.json({ conversation, anchorIds: prior.anchorIds });
    const nodes = relevantNodes(state.mindNodes, `${text}\n${conversation.anchor ?? ''}`);
    const reference = nodes.length
      ? `可以从「${nodes.map(({ label }) => label).join('、')}」这些知识锚点入手。`
      : '';
    const question = Array.from(text.trim()).slice(0, 72).join('');
    const reply = `针对「${question}」，${reference || '先把抽象定义换成一个具体例子。'}在这组黑洞演示中，可以点开[[事件视界]]看边界的含义，再用[[测地线]]解释光沿什么路径传播。`;
    const stamp = nextRevision(conversation.updatedAt);
    const messages: Conversation['messages'] = [
      ...conversation.messages,
      { id: crypto.randomUUID(), role: 'user', text, createdAt: stamp },
      { id: crypto.randomUUID(), role: 'assistant', text: reply, createdAt: stamp },
    ];
    if (new TextEncoder().encode(JSON.stringify(messages)).byteLength > 192 * 1024) {
      fail(413, '本卡片对话已达长度上限，请开新卡继续。');
    }
    conversation.messages = messages;
    conversation.updatedAt = stamp;
    const anchorIds = nodes.map(({ id }) => id);
    if (key) chats.set(key, { id: conversationId, text, anchorIds });
    return Response.json({ conversation, anchorIds });
  }

  function verify(body: Body) {
    fields(body, 'highlightId', 'explanation', 'byok');
    const highlightId = id(body.highlightId);
    const explanation = raw(body.explanation, questionLimit);
    if (body.byok !== undefined) fail(400, '演示模式仅使用本地仿真模型。');
    const highlight = find(state.highlights, highlightId);
    const existing = state.mindNodes.find((node) => node.highlightId === highlight.id);
    if (existing) {
      return Response.json({
        passed: true,
        feedback: '这条摘录已通过复述检验。',
        highlight,
        node: existing,
      });
    }
    const reason = checkExplanation(explanation, highlight.quote);
    if (reason) return Response.json({ passed: false, feedback: reason, highlight, node: null });

    const node: MindNode = {
      id: crypto.randomUUID(),
      highlightId: highlight.id,
      label:
        highlight.id === idForFixture(13)
          ? '事件视界'
          : Array.from(highlight.quote.trim().split(/[，。；：\n]/u)[0] || highlight.quote.trim())
              .slice(0, 24)
              .join(''),
      explanation,
      createdAt: now(),
    };
    state.mindNodes.push(node);
    highlight.status = 'digested';
    return Response.json({
      passed: true,
      feedback: '已用自己的话说明概念，点亮知识锚点。',
      highlight,
      node,
    });
  }

  function changeResource(bucket: string, target: string, method: string, body: Body, url: URL) {
    if (!uuid.test(target)) fail(404, missingError);
    const patch = method === 'PATCH';
    if (bucket === 'conversations') {
      const conversation = find(state.conversations, target);
      const revision = url.searchParams.get('revision');
      if (revision != null && revision !== conversation.updatedAt)
        fail(409, '卡片已更新，请重新读取后核对。');
      if (patch) {
        fields(body, 'title');
        conversation.title = raw(body.title, titleLimit);
        conversation.updatedAt = nextRevision(conversation.updatedAt);
        return Response.json({ conversation });
      }
      if (
        state.conversations.some(
          ({ parentId, sourceConversationId }) =>
            parentId === target || sourceConversationId === target,
        ) ||
        state.highlights.some(({ conversationId }) => conversationId === target)
      ) {
        fail(409, '此卡片仍有衍生卡片或摘录。');
      }
      state.conversations = state.conversations.filter(({ id }) => id !== target);
      for (const [key, item] of chats) if (item.id === target) chats.delete(key);
      for (const item of creates.values()) if (item.id === target) item.input = '';
    } else if (bucket === 'highlights') {
      const highlight = find(state.highlights, target);
      const revision = url.searchParams.get('revision');
      if (!patch && revision != null && String(highlight.revision) !== revision)
        fail(409, '摘录已在其他设备更新，请重新读取后确认。');
      if (patch) fields(body, 'quote');
      const quote = patch ? raw(body.quote, sourceLimit) : null;
      if (highlight.status === 'digested') fail(409, '请先移除与此摘录关联的思维节点。');
      if (quote !== null) {
        highlight.quote = quote;
        highlight.revision = (highlight.revision ?? 0) + 1;
        Reflect.deleteProperty(highlight, 'sourceOffset');
        return Response.json({ highlight });
      }
      state.highlights = state.highlights.filter(({ id }) => id !== target);
      for (const item of excerpts.values()) if (item.id === target) item.input = '';
    } else {
      if (patch) fail(405, '修改理解内容前须重新进行费曼复述。');
      const node = find(state.mindNodes, target);
      const highlight = find(state.highlights, node.highlightId);
      state.mindNodes = state.mindNodes.filter(({ id }) => id !== target);
      highlight.status = 'pending';
      highlight.revision = (highlight.revision ?? 0) + 1;
    }
    return Response.json({ ok: true });
  }

  return (path, method, body, url, key) => {
    if (path !== prefix && !path.startsWith(prefix + '/')) return undefined;
    try {
      if (path === prefix && method === 'GET')
        return Response.json({ ...state, createdCardId: key ? creates.get(key)?.id : undefined });
      if (method === 'POST') {
        if (key !== null && !/^[\w.-]{1,128}$/.test(key)) fail(400, '幂等键格式不正确。');
        if (path === prefix + '/conversations') return createConversation(body, key);
        if (path === prefix + '/highlights') return createHighlight(body, key);
        if (path === prefix + '/chat') return chat(body, key);
        if (path === prefix + '/feynman-verify') return verify(body);
      }
      if (method === 'PATCH' || method === 'DELETE') {
        const resource = /^\/api\/explore\/(conversations|highlights|mind-nodes)\/([^/]+)$/.exec(
          path,
        );
        if (resource) return changeResource(resource[1], resource[2], method, body, url);
      }
      return undefined;
    } catch (error) {
      if (error instanceof DemoExploreError) {
        return Response.json({ error: error.message }, { status: error.status });
      }
      throw error;
    }
  };
}
