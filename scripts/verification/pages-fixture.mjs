// 联系人、学习、塔罗三页界面验收用的离线合成数据。
// seedPages()：向账号、联系人与消息表写入合成联系人和对话，向学习数据表写入课程、作答与错题，
// 再经手记同步接口写入塔罗记录。全部为合成样例，不读取 .env、不访问外网；合成联系人账号没有可用密码，无法登录。
import { randomBytes, randomUUID } from 'node:crypto';
import { deck, spreads } from '../../shared/deck.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// 可复现的伪随机数：同样的输入每次生成同样的数据，截图可以前后对比。
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 由伪随机数生成合法的 UUID（校验器不接受大量位为 0 的编号）。
function uuidOf(random) {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (kind) => {
    const value = Math.floor(random() * 16);
    return (kind === 'x' ? value : (value & 0x3) | 8).toString(16);
  });
}

// ---------------------------------------------------------------- 联系人

// [账号, 显示名, 城市, 简介, 未读条数, 最后一条消息距今的分钟数]
const CONTACTS = [
  ['wanfeng', '林晚风', '杭州', '拍照的人，也在学做咖啡。', 2, 35],
  ['chenyu', '陈屿', '上海', '工作日写代码，周末骑车。', 0, 180],
  ['suli', '苏黎', '成都', '在找一碗最好吃的担担面。', 1, 26 * 60],
  ['zhouxu', '周叙', '北京', '文字工作者，养了一只猫叫馒头。', 1, 300],
  ['hezhixia', '何知夏', '广州', '植物爱好者，阳台上种满了薄荷。', 0, 3 * DAY / MINUTE],
  ['guoyuanhang', '郭远航', '深圳', '跑步、爬山，偶尔下厨。', 0, 2 * DAY / MINUTE],
  ['yeqingwu', '叶青梧', '南京', '在读建筑与城市，喜欢散步。', 3, 90],
  ['tangxiaoman', '唐小满', '武汉', '手账、胶片和旧书。', 1, 8 * HOUR / MINUTE],
  ['luoyizhou', '罗一舟', '重庆', '火锅忠实爱好者。', 1, 8 * DAY / MINUTE],
  ['xunanxing', '许南星', '西安', '夜跑和天文。', 0, 30 * HOUR / MINUTE],
  ['shenmobai', '沈墨白', '苏州', '园林、评弹与茶。', 0, 12 * DAY / MINUTE],
  ['hanqinghe', '韩青禾', '长沙', '在学吉他，进度缓慢。', 0, 20 * DAY / MINUTE],
];
// 高密度状态追加的联系人
const EXTRA_CONTACTS = [
  ['qingchuan', '顾清川', '青岛', '海边长大，离不开风。'],
  ['bailu', '白鹿原上', '西安', '在写一个很长的故事。'],
  ['yilisha', '一粒沙', '兰州', '慢慢走，别着急。'],
  ['nanshan', '南山南', '深圳', '周末爬山队队员。'],
  ['postman', '迟到的邮差', '成都', '收集旧邮票和明信片。'],
  ['muzili', '木子李', '长沙', '茶颜重度爱好者。'],
  ['chenpi', '陈皮糖', '广州', '会做很好吃的糖水。'],
  ['week8', '星期八', '厦门', '想每天都在放假。'],
  ['saltfish', '一只咸鱼', '佛山', '躺平是一种态度。'],
  ['halfsugar', '半糖去冰', '昆明', '四季如春，心情也是。'],
  ['windstreet', '风住的街道', '大连', '骑车子追落日。'],
  ['northisle', '北岛以北', '哈尔滨', '冬天看雪，夏天看云。'],
  ['marchwhale', '三月的鲸', '宁波', '喜欢海和一切蓝色的东西。'],
  ['nocoriander', '不吃香菜', '郑州', '美食博主，正在减肥。'],
  ['fouram', '凌晨四点', '杭州', '夜猫子，白天别找我。'],
  ['aman', '阿蛮', '重庆', '在学陶艺。'],
  ['laobai', '老白', '天津', '说相声的，业余的。'],
  ['xiaoman', '小满', '苏州', '养了两只猫。'],
  ['alan', '阿岚', '南京', '喜欢徒步和露营。'],
  ['zhuliguan', '竹里馆', '无锡', '读书、写字、种竹子。'],
  ['snowy', '晚来天欲雪', '乌鲁木齐', '在很远的北方问候你。'],
  ['fisherman', '桥下钓翁', '合肥', '钓不钓得到无所谓。'],
  ['chai', '一只柴', '南昌', '柴犬的铲屎官。'],
  ['lemon', '柠檬不酸', '福州', '在做一杯好喝的柠檬茶。'],
  ['deepblue', '深海不蓝', '贵阳', '潜水量刚满二十瓶。'],
  ['marchhare', '三月兔', '南宁', '总是迟到，但总会到。'],
  ['songfeng', '松风', '呼和浩特', '草原上骑马的人。'],
  ['zheergen', '折耳根', '拉萨', '在高原上种了一片菜园。'],
];
// 高密度状态下的超长昵称（超过 30 个字），用来检验折行
const LONG_NAMES = {
  zhouxu: '一只在深夜里慢慢爬坡也想看看山顶日出的蜗牛和她的三个好朋友们的旅行日记',
  luoyizhou: '把每一顿饭都认真做完然后拍一百张照片再挑一张发出来的厨房魔法师阿姐',
};
// 对话：1 对方，0 我
const THREADS = {
  wanfeng: [
    [1, '周末去山里拍照吗？天气预报说是晴天。'],
    [0, '想去！几点出发？'],
    [1, '七点吧，路上买早餐。'],
    [0, '好，我顺路接你。'],
    [1, '那我把三脚架也带上。'],
    [1, '对了，上次说的那块渐变镜，你找到了吗？'],
  ],
  chenyu: [
    [1, '今天骑到江边，风太大了。'],
    [0, '多少公里？'],
    [1, '三十二，回来腿都软了。'],
    [0, '下次叫我，我也想试试那条路线。'],
  ],
  suli: [
    [0, '那家担担面怎么样？'],
    [1, '排了四十分钟，值得。下次带你去。'],
  ],
  zhouxu: [
    [1, '馒头今天把我的稿子踩了一脚。'],
    [0, '它觉得写得不好。'],
    [1, '很有可能。'],
    [1, '要不周末出来坐坐？我带上新写的稿子。'],
  ],
  yeqingwu: [
    [1, '我在平江路，这边的老房子太好看了。'],
    [1, '发你几张照片。'],
    [1, '你上次说的那本书，叫什么来着？'],
  ],
  tangxiaoman: [
    [0, '冲洗出来的胶卷到了。'],
    [1, '快拍给我看！'],
    [1, '回头借我扫描一遍好不好？'],
  ],
  luoyizhou: [[1, '周五晚上火锅，老地方？'], [1, '带上你上次说的那家店的地址。']],
  xunanxing: [
    [1, '今晚猎户座特别亮。'],
    [0, '可惜这边是阴天。'],
  ],
};
const SHORT_THREADS = [
  [[1, '早，今天记得带伞。'], [0, '收到，谢谢提醒。']],
  [[0, '上次的照片修好了，发你。'], [1, '太好看了！'], [1, '求原图。']],
  [[1, '周末有安排吗？'], [0, '暂时没有，怎么？'], [1, '想约你去逛展。']],
  [[1, '那本书我看完了，周末还你。']],
  [[0, '生日快乐！'], [1, '谢谢你，还记得。']],
];
// 高密度状态：超过一屏的长消息，末尾带一串不能断行的字符，用来检验折行
const LONG_MESSAGE =
  '周六的行程我重新排了一下：上午先去老城区那家新开的咖啡馆，老板是从成都搬来的，据说冰滴做得很好；中午在巷口吃面；下午如果天气好就去江边拍照，我带了那块新买的渐变镜，顺便把三脚架也带上，你可以少背一点东西。要是下雨就改成去看那部一直想看的纪录片，晚上再一起吃饭，地方你来定，我都可以。另外帮我问一下小满来不来，她上次说想认识一下喜欢拍照的朋友。备用联系人编号：AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function seedContacts({ app, account, dense }) {
  const db = app.store.db,
    owner = db.prepare('SELECT * FROM users WHERE id=?').get(account.user.id);
  const people = (dense ? CONTACTS.concat(EXTRA_CONTACTS) : CONTACTS).map(
    ([name, displayName, city, bio, unread, minutes], index) => ({
      name,
      displayName: (dense && LONG_NAMES[name]) || displayName,
      city,
      bio,
      unread: unread ?? (index % 4 === 1 ? 1 : 0),
      minutes: minutes ?? (index - CONTACTS.length + 1) * 47 + 40,
    }),
  );
  // 直接写入账号与联系人表：这些合成账号没有可用密码，无法登录。
  const insertUser = db.prepare(
    "INSERT INTO users(id,username,display_name,bio,city,password,role,space,created_at) VALUES(?,?,?,?,?,?,'member',?,?)",
  );
  const insertContact = db.prepare('INSERT INTO contacts VALUES(?,?,?,?,?)');
  const link = (a, b, requester, status) => {
    const [x, y] = [a, b].sort();
    insertContact.run(x, y, requester, status, new Date().toISOString());
  };
  const addUser = (name, displayName, city = '', bio = '') => {
    const id = randomUUID();
    insertUser.run(
      id,
      'pages_' + name,
      displayName,
      bio,
      city,
      // 不是合法的密码散列格式，这个账号无法用来登录。
      'unusable-' + randomBytes(16).toString('hex'),
      id,
      new Date().toISOString(),
    );
    return id;
  };
  const ids = {};
  for (const person of people) {
    ids[person.name] = addUser(person.name, person.displayName, person.city, person.bio);
    link(owner.id, ids[person.name], owner.id, 'accepted');
  }
  // 待处理的申请：两位希望添加当前账号，当前账号向另一位发出过申请。
  for (const [name, displayName] of [
    ['qiuhe', '秋禾'],
    ['luqing', '陆青'],
  ]) {
    const id = addUser(name, displayName);
    link(id, owner.id, id, 'pending');
  }
  const outgoing = addUser('yanzhi', '燕子归');
  link(owner.id, outgoing, owner.id, 'pending');
  const put = db.prepare(
    'INSERT INTO direct_messages(id,sender,recipient,content,created_at) VALUES(?,?,?,?,?)',
  );
  const send = (thread, other, minutes, unread) => {
    // 从最后一条往前推时间，再按时间顺序写入，序号才与时间一致。
    const times = thread.map((_, index) =>
      new Date(
        Date.now() - minutes * MINUTE - (thread.length - 1 - index) * 4 * MINUTE,
      ).toISOString(),
    );
    const rows = thread.map(([side, content], index) => ({
      from: side ? other : owner.id,
      to: side ? owner.id : other,
      content,
      at: times[index],
    }));
    for (const row of rows)
      row.seq = Number(
        put.run(randomUUID(), row.from, row.to, row.content, row.at).lastInsertRowid,
      );
    const theirs = rows.filter((row) => row.from === other);
    if (!unread || !theirs.length) return;
    // 已读位置停在倒数第 unread 条对方消息之前。
    const readSeq = theirs[Math.max(0, theirs.length - unread - 1)].seq;
    db.prepare('INSERT INTO direct_message_reads VALUES(?,?,?)').run(owner.id, other, readSeq);
  };
  for (const person of people) {
    const other = ids[person.name];
    const base = THREADS[person.name];
    if (base) send(base, other, person.minutes, person.unread);
    else if (dense)
      send(
        SHORT_THREADS[Object.keys(ids).indexOf(person.name) % SHORT_THREADS.length],
        other,
        person.minutes,
        person.unread,
      );
  }
  if (dense) {
    // 一段超过一屏的对话：超过 100 条，检验「加载更早消息」。
    const other = ids.hanqinghe;
    const long = Array.from({ length: 124 }, (_, index) => [
      index % 3 === 0 ? 1 : 0,
      `这是第 ${index + 1} 条合成消息，用来检查长对话里的滚动和定位。`,
    ]);
    long.push([1, LONG_MESSAGE]);
    send(long, other, 12, 2);
  }
  const location = db.prepare('INSERT INTO locations VALUES(?,?,?,?,?,?)');
  const share = (id, latitude, longitude, accuracy, ttlMinutes) =>
    location.run(
      id,
      latitude,
      longitude,
      Math.max(accuracy, 150),
      new Date().toISOString(),
      Date.now() + ttlMinutes * MINUTE,
    );
  share(ids.wanfeng, 30.274, 120.155, 180, 60);
  share(ids.chenyu, 31.23, 121.474, 240, 15);
  if (dense) share(owner.id, 30.258, 120.13, 160, 15);
}

// ---------------------------------------------------------------- 学习

const LESSONS = [
  {
    topic: 'Python 装饰器',
    title: 'Python 装饰器：给函数包一层新行为',
    choiceCount: 3,
    shortCount: 1,
    paragraphs: [
      '装饰器本身也是一个函数：它接收一个函数，返回一个新函数。写 `@某装饰器` 的时候，Python 会在函数定义完成之后立刻调用它，并用返回的结果替换原来的函数名。整个过程发生在模块被导入的时候，而不是每次调用的时候。',
      '所以装饰器最适合放那些和函数主要逻辑无关的事情，比如记录耗时、检查参数、缓存结果或者核对权限。把这些重复的代码抽走以后，原来的函数只保留它真正要做的事，读起来会清楚很多。',
      '写装饰器时记得用 `functools.wraps` 把原函数的名字和文档带过来，否则调试和生成文档时会丢失信息。如果希望装饰器自己也能接收参数，就再包一层：外层函数负责接收参数，内层函数才是真正的装饰器。',
    ],
    questions: [
      {
        kind: 'choice',
        prompt: '加上 `@timer` 以后，装饰器里的代码在什么时候执行？',
        options: [
          '每次调用被装饰的函数时，从头到尾执行一遍',
          '函数定义完成时执行一次，之后调用的是它返回的新函数',
          '只有在程序退出时才执行',
          '需要手动调用 `timer()` 之后才会执行',
        ],
        correctIndex: 1,
        explanation:
          '装饰器在 `def` 语句执行完之后立刻运行，并把返回的可调用对象绑定到原来的函数名上。之后每次调用这个名字，运行的都是装饰器返回的新函数，装饰器本身不会再执行。',
      },
      {
        kind: 'choice',
        prompt: '`functools.wraps` 的作用是什么？',
        options: [
          '让函数运行得更快',
          '把函数变成异步函数',
          '把原函数的名字、文档字符串等属性复制到包装函数上',
          '自动给函数的结果加上缓存',
        ],
        correctIndex: 2,
        explanation:
          '包装函数是一个新的函数对象，它的名字和文档默认都是自己的。`wraps` 会把原函数的元数据复制过来，这样日志、调试信息和文档里显示的仍然是原函数。',
      },
      {
        kind: 'choice',
        prompt: '下面哪种情况需要写成「三层」的装饰器？',
        options: [
          '装饰一个类的方法',
          '装饰器需要接收参数，例如 `@retry(times=3)`',
          '被装饰的函数有返回值',
          '装饰器内部要打印日志',
        ],
        correctIndex: 1,
        explanation:
          '带参数的装饰器在最外面多了一层函数：它先接收参数并返回真正的装饰器，这个装饰器再接收被装饰的函数。`@retry(times=3)` 会先调用 `retry(times=3)`，再用得到的结果去装饰下面的函数。',
      },
      {
        kind: 'short',
        prompt:
          '用自己的话解释：为什么说装饰器「在导入时执行，而不是在调用时执行」？这样设计有什么好处？',
        referenceAnswer:
          '装饰器在 `def` 语句执行完之后立即运行，返回的新函数替换了原来的名字；之后每次调用，调用的都是这个新函数。好处是替换只发生一次，调用时没有额外的查找开销，而且函数在模块导入之后就已经具备了包装后的行为。',
        rubric: [
          '指出装饰器在函数定义（导入）时执行一次',
          '指出之后调用的是装饰器返回的新函数',
          '说出至少一个好处，例如逻辑分离、调用时没有额外开销',
        ],
        explanation:
          '对照评分要点检查自己的回答：是否说清了「只执行一次」和「调用的是新函数」，以及是否给出了具体的好处。',
      },
    ],
  },
  {
    topic: '英语虚拟语气',
    title: '英语虚拟语气：把「不可能」和「万一」说清楚',
    choiceCount: 2,
    shortCount: 1,
    paragraphs: [
      "虚拟语气用来表达和事实相反，或者不太可能实现的假设。最常见的句型是 if 从句里用过去式（be 动词一律用 were），主句用 would、could 或 might 加动词原形，例如 If I were you, I would take the offer. 它说的是「我现在不是你」，和事实相反。",
      '如果谈的是过去没有发生的事，if 从句要用 had 加过去分词，主句用 would have 加过去分词：If she had left earlier, she would have caught the train. 一句话里前后时间也可以不一致，这时要分别按照各自的时间来选择形式。',
      "除了 if 从句，wish、would rather、It's time 以及表示建议、要求的词后面也常用虚拟语气，形式是「that + 主语 + (should) + 动词原形」，其中 should 常常被省略。建议把「与现在相反」「与过去相反」和「建议要求」这三类各记两个例句，比死记规则更容易用出来。",
    ],
    questions: [
      {
        kind: 'choice',
        prompt: 'If I ___ you, I would take the offer.',
        options: ['am', 'was', 'were', 'be'],
        correctIndex: 2,
        explanation: '与现在事实相反的假设中，if 从句用过去式，be 动词一律用 were，不管主语是什么人。',
      },
      {
        kind: 'choice',
        prompt: 'If he ___ harder, he would have passed the exam.',
        options: ['studies', 'studied', 'had studied', 'has studied'],
        correctIndex: 2,
        explanation: '谈过去没有发生的事，if 从句用 had 加过去分词，主句用 would have 加过去分词。',
      },
      {
        kind: 'short',
        prompt: '用一句话写出「与过去事实相反」的假设，并说明如果从句和主句的时间不一致，应该怎么处理。',
        referenceAnswer:
          '例如：If I had set an alarm, I would not be late now. 从句说的是过去（had set），主句说的是现在（would not be），两边各自按照自己的时间选择形式。',
        rubric: [
          '例句的 if 从句使用了 had + 过去分词',
          '主句使用了 would / could / might have + 过去分词，或者按现在时间使用 would + 动词原形',
          '说明了前后时间不一致时，各自按各自的时间选择形式',
        ],
        explanation:
          '先看从句的时间和主句的时间是否一致；不一致时，两边各自按各自的时间选择形式，不要因为从句是过去时就机械地让主句也用完成形式。',
      },
    ],
  },
  {
    topic: '哈希表冲突处理',
    title: '哈希表冲突处理：从拉链法到开放寻址',
    choiceCount: 6,
    shortCount: 2,
    paragraphs: [
      '哈希表先用哈希函数把键换算成一个下标，再直接跳到对应的位置存取数据，所以平均情况下插入和查找都接近常数时间。但两个不同的键完全可能算出同一个下标，这就是冲突；处理冲突的办法，决定了哈希表在最坏情况下的表现。',
      '最常见的两种做法是链地址法（拉链法）和开放寻址法。链地址法把落到同一个桶里的条目串成一条链表或数组，实现简单，删除也方便；开放寻址法在冲突时按探测序列在表内另找一个空位，更省内存，但对装载因子更敏感。无论哪种做法，装载因子升高都会让冲突变多，所以表需要及时扩容，并重新计算所有键的位置。',
      '实践中有三件事最值得留意：选一个能让键均匀分布的哈希函数，设置合理的初始容量和装载因子阈值，以及想清楚键的类型。如果键本身分布不均，或者哈希函数只用了键的一小部分信息，再多的桶也帮不上忙。',
    ],
    questions: [
      {
        kind: 'choice',
        prompt: '所有键都落到同一个桶里时，哈希表查找一个键的最坏时间复杂度是多少？',
        options: ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'],
        correctIndex: 2,
        explanation:
          '当所有键都冲突到同一个位置时，查找需要逐个比较这个位置上的所有条目，时间与条目数 n 成正比。好的哈希函数和合理的装载因子，就是为了让这种情况几乎不发生。',
      },
      {
        kind: 'choice',
        prompt: '链地址法（拉链法）处理冲突的做法是？',
        options: [
          '冲突时直接覆盖原来的条目',
          '把落到同一个桶里的所有条目用链表或数组串起来',
          '冲突时放弃插入并返回错误',
          '把键转换成整数后插入另一张表',
        ],
        correctIndex: 1,
        explanation:
          '链地址法为每个桶维护一条链表（或数组）。发生冲突的条目追加到这条链上；查找时先用哈希值定位桶，再在桶内逐个比较键。',
      },
      {
        kind: 'choice',
        prompt: '开放寻址法在发生冲突时会怎样？',
        options: [
          '把新条目写到一张溢出表里',
          '按某个探测序列在表内寻找下一个空位',
          '丢弃新条目并报错',
          '把桶扩容成原来的两倍',
        ],
        correctIndex: 1,
        explanation:
          '开放寻址法要求所有条目都存放在表内。发生冲突时，按照线性探测、二次探测或双重哈希等探测序列，依次检查后面的位置，直到找到空位。',
      },
      {
        kind: 'choice',
        prompt: '哈希表的装载因子（load factor）指的是？',
        options: [
          '哈希函数返回值的范围大小',
          '已存入的条目数除以桶的数量',
          '发生冲突的条目所占的比例',
          '表的内存占用占总内存的比例',
        ],
        correctIndex: 1,
        explanation:
          '装载因子等于表中已有条目数除以桶（或槽位）的数量。它越高，说明表越满，发生冲突的概率越大，平均查找时间也越长。',
      },
      {
        kind: 'choice',
        prompt: '线性探测的主要缺点是什么？',
        options: [
          '每次插入都需要移动大量条目',
          '容易出现「一次聚集」，连续被占用的位置越拉越长',
          '不能用于删除操作',
          '需要的内存是链地址法的两倍',
        ],
        correctIndex: 1,
        explanation:
          '线性探测每次只往后挪一格。一旦表中出现一段连续被占用的位置，之后落到这一段的键都要探测到段尾才能找到空位，这段区域还会继续变长，这叫做一次聚集。',
      },
      {
        kind: 'choice',
        prompt: '双重哈希（double hashing）用到的第二个哈希函数是为了什么？',
        options: [
          '在第一个哈希函数出错时作为备用',
          '让探测的步长随键变化，减少聚集',
          '把键加密后再存储',
          '计算装载因子',
        ],
        correctIndex: 1,
        explanation:
          '双重哈希在冲突时用第二个哈希函数计算探测步长。不同的键有不同的步长，它们不会沿着同一条探测序列前进，从而减轻线性探测和二次探测中的聚集现象。',
      },
      {
        kind: 'short',
        prompt: '用自己的话说明：为什么装载因子越高，哈希表的平均查找时间越长？',
        referenceAnswer:
          '装载因子越高，表越满，新插入或查找的键碰到已被占用位置的概率越大，需要探测或比较的次数就越多。链地址法下每个桶的平均链长等于装载因子；开放寻址法下探测次数会随装载因子接近 1 而急剧增加。',
        rubric: [
          '指出装载因子高意味着表更满、冲突更多',
          '说明冲突增多导致需要比较或探测的次数增加',
          '提到链地址法或开放寻址法中至少一种的具体表现',
        ],
        explanation:
          '从冲突的概率入手：表越满，空位越少，发生冲突的可能性越大；每次冲突都要多比较或探测几次，所以平均查找时间随装载因子上升。',
      },
      {
        kind: 'short',
        prompt: '比较链地址法和开放寻址法各适合什么场景，并各举一个原因。',
        referenceAnswer:
          '链地址法实现简单、删除方便，在装载因子较高或删除频繁的场景下仍然稳定，适合桶数难以预估的场合；开放寻址法把所有数据存在表内，没有指针开销，缓存友好，适合数据量小、装载因子较低、对内存或访问速度敏感的场合。',
        rubric: [
          '说出链地址法的一个特点或适用场景',
          '说出开放寻址法的一个特点或适用场景',
          '两种方法各给出了原因，而不是只下结论',
        ],
        explanation:
          '可以从三方面比较：内存开销（指针与缓存友好）、对装载因子的敏感程度、以及删除操作的难易。',
      },
    ],
  },
];
// 高密度状态追加的课程：[知识点, 生成状态]
const EXTRA_LESSONS = [
  ['Raft 共识算法', 'generating'],
  ['生僻字速记', 'error'],
  ['二叉树的遍历', 'ready'],
  ['条件概率与贝叶斯公式', 'ready'],
  ['矩阵乘法', 'ready'],
  ['TCP 连接管理', 'generating'],
  ['Git 分支与合并', 'ready'],
  ['博弈论入门：纳什均衡', 'ready'],
  ['JavaScript 事件循环', 'ready'],
];
const LONG_TITLE =
  '从零开始理解分布式系统中的共识算法：以 Raft 为例，结合一次真实的 Leader 选举与日志复制过程，说明为什么「多数派」比「全部确认」更实用';

// 课程的编号需要是合法的 UUID：列表翻页时会按 UUID 解析游标。
function lessonRows(dense) {
  const random = rng(41);
  const rows = LESSONS.map((lesson, index) => ({
    ...lesson,
    id: uuidOf(random),
    status: index === 2 && !dense ? 'generating' : 'ready',
    ago: [3 * HOUR, DAY + 2 * HOUR, 2 * DAY][index],
  }));
  if (!dense) return rows;
  return rows.concat(
    EXTRA_LESSONS.map(([topic, status], index) => ({
      topic,
      title: index === 0 ? LONG_TITLE : topic,
      choiceCount: 4 + (index % 5) * 2,
      shortCount: 2,
      id: uuidOf(random),
      status,
      ago: (index + 3) * 9 * HOUR,
    })),
  );
}

function seedLearning({ app, account, dense }) {
  const db = app.store.db,
    owner = account.user.id;
  const putLesson = db.prepare(
    "INSERT INTO learning_lessons(owner,id,input,status,data,error,created_at) VALUES(?,?,?,?,?,?,?)",
  );
  const putAttempt = db.prepare(
    "INSERT INTO learning_attempts(owner,id,lesson_id,question_id,input,status,result,created_at) VALUES(?,?,?,?,'','done',?,?)",
  );
  const putWrong = db.prepare('INSERT INTO learning_wrong VALUES(?,?,?,?,?,?,?,?)');
  for (const lesson of lessonRows(dense)) {
    const createdAt = new Date(Date.now() - lesson.ago).toISOString();
    const input = {
      id: lesson.id,
      topic: lesson.topic,
      level: 'beginner',
      choiceCount: lesson.choiceCount,
      shortCount: lesson.shortCount,
      background: true,
    };
    const total = lesson.choiceCount + lesson.shortCount;
    const data =
      lesson.status === 'ready'
        ? {
            title: lesson.title,
            explanation: lesson.paragraphs ? lesson.paragraphs.join('\n\n') : `关于「${lesson.topic}」的合成讲解。`,
            questions: lesson.questions || [
              {
                kind: 'choice',
                prompt: `学习「${lesson.topic}」时，最先应该弄清楚的是哪一点？`,
                options: ['定义条文', '它要解决的问题', '术语数量', '所在章节'],
                correctIndex: 1,
                explanation: `把「${lesson.topic}」放回它要解决的问题里，理解会更牢固。`,
              },
              {
                kind: 'short',
                prompt: `用自己的话解释：「${lesson.topic}」要解决的是什么问题？`,
                referenceAnswer: '用两三句话说明它出现的场景、要达成的目标。',
                rubric: ['说出了场景', '说出了目标'],
                explanation: '先写场景，再写目标。',
              },
            ],
            progress: { stage: 'questions', completed: lesson.questions?.length || 2, total },
          }
        : lesson.status === 'generating'
          ? {
              title: lesson.title,
              explanation: lesson.paragraphs ? lesson.paragraphs.join('\n\n') : `关于「${lesson.topic}」的合成讲解，练习仍在准备中。`,
              questions: (lesson.questions || []).slice(0, 2),
              progress: { stage: 'questions', completed: Math.floor(total * 0.6), total },
            }
          : null;
    putLesson.run(
      owner,
      lesson.id,
      JSON.stringify(input),
      lesson.status,
      data ? JSON.stringify(data) : null,
      lesson.status === 'error' ? '模型没有返回结果，未自动重试。' : null,
      createdAt,
    );
    // 第一份课程有两道题已作答；高密度时第三份课程再答三道。
    const answered = [];
    if (lesson.status === 'ready' && lesson.topic === LESSONS[0].topic) {
      answered.push([0, { choiceIndex: 0 }], [1, { choiceIndex: 2 }]);
      if (dense) answered.push([2, { choiceIndex: 1 }]);
    }
    if (dense && lesson.status === 'ready' && lesson.topic === LESSONS[2].topic)
      answered.push([0, { choiceIndex: 2 }], [1, { choiceIndex: 0 }], [3, { choiceIndex: 1 }]);
    for (const [index, answer] of answered) {
      const question = data.questions[index],
        id = randomUUID(),
        score = answer.choiceIndex === question.correctIndex ? 100 : 0,
        passed = score >= 80,
        at = new Date(Date.now() - lesson.ago / 2).toISOString();
      const result = {
        id,
        lessonId: lesson.id,
        questionId: 'q' + (index + 1),
        questionRevision: question.revision || 1,
        question: { kind: question.kind, prompt: question.prompt, options: question.options },
        answer,
        score,
        feedback: question.explanation,
        passed,
        method: 'exact',
        explanation: question.explanation,
        correctIndex: question.correctIndex,
        createdAt: at,
      };
      putAttempt.run(owner, id, lesson.id, 'q' + (index + 1), JSON.stringify(result), at);
      if (!passed) putWrong.run(owner, lesson.id, 'q' + (index + 1), id, 1, 1, 0, at);
    }
  }
}

// ---------------------------------------------------------------- 塔罗手记

const QUESTIONS = [
  '我该如何面对最近工作里的倦怠感？',
  '这段关系里，我真正需要的是什么？',
  '最近什么事情最让我消耗？',
  '接下来三个月，我应该把精力放在哪里？',
  '我该不该接受这个新的机会？',
  '怎样才能和家里人更好地沟通？',
  '是什么让我一直迟迟没有开始那个计划？',
  '我现在最需要放下的是什么？',
  '这次搬家对我来说意味着什么？',
  '怎样找回对工作的热情？',
];
const SUMMARIES = [
  '倦怠不是因为你不够努力，而是因为方向太多、反馈太少。先完成一件小事，让节奏回来。',
  '这段关系里，你更在意的是被理解，而不是被安排。把感受说出来，比等待对方猜到更有效。',
  '消耗你的并不是事情本身，而是一直没有说出口的「不」。先划清一条边界，看看会发生什么。',
  '把精力放在能积累的事情上：一次深入的对话、一项练熟的能力，都比同时追赶几件事更有回报。',
  '机会本身并不决定结果，你为它准备的方式才决定。先确认自己愿意为此放弃什么。',
];
const ADVICE = [
  ['今天只列出三件必须完成的事，做完就停。', '把最近一次让你有成就感的工作记下来。', '和信任的人聊一次，不必急着要答案。'],
  ['本周找一个不被打扰的时间，写下自己真正的需要。', '先倾听一次，不急着反驳。', '把期待说具体，而不是说「你懂我」。'],
  ['列出本周可以不做的事情，并真的不做。', '把一条边界告诉相关的人。', '留出一段完全属于自己的时间。'],
];

function readings(dense) {
  const random = rng(dense ? 20261205 : 20261204),
    count = dense ? 28 : 5,
    list = [];
  for (let index = 0; index < count; index += 1) {
    const spread = index % 3 === 0 ? 'single' : 'three',
      positions = spreads[spread].positions,
      used = new Set(),
      cards = positions.map((position) => {
        let card;
        do card = deck[Math.floor(random() * deck.length)];
        while (used.has(card.id));
        used.add(card.id);
        return { id: card.id, reversed: random() < 0.4, position };
      });
    const withAnalysis = index % 4 !== 3,
      question =
        dense && index === 2
          ? '当工作和家庭同时需要我的时候，我该怎样分配有限的时间和精力，才能既不辜负重要的人，也不把自己耗尽？'
          : QUESTIONS[index % QUESTIONS.length];
    list.push({
      id: uuidOf(random),
      createdAt: new Date(Date.now() - (index * 31 + 2) * HOUR).toISOString(),
      question,
      spread,
      cards,
      analysis: withAnalysis
        ? {
            summary: SUMMARIES[index % SUMMARIES.length],
            cards: cards.map((card) => {
              const info = deck.find((item) => item.id === card.id);
              return {
                title: `${card.position} · ${info.name}（${card.reversed ? '逆位' : '正位'}）`,
                text: card.reversed ? info.reversed : info.upright,
              };
            }),
            advice: ADVICE[index % ADVICE.length],
          }
        : null,
      source: withAnalysis ? 'deepseek' : 'local',
      ...(withAnalysis ? { model: 'synthetic-model' } : {}),
    });
  }
  return list;
}

async function seedTarot({ server, account, dense }) {
  const entries = readings(dense).map((data) => ({ id: data.id, deleted: false, data }));
  for (let index = 0; index < entries.length; index += 100) {
    const response = await fetch(server.replace(/\/$/, '') + '/api/sync', {
      method: 'POST',
      headers: { Authorization: `Bearer ${account.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries: entries.slice(index, index + 100) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`/api/sync 返回 ${response.status}：${(await response.text()).slice(0, 200)}`);
  }
}

/** 写入三页的合成数据。dense 为 false 时是日常数量，为 true 时是高密度的长列表。 */
export async function seedPages({ app, server, account, dense = false } = {}) {
  if (!account?.token) throw new Error('seedPages 需要 bootstrap 响应里的登录态 token。');
  seedContacts({ app, account, dense });
  seedLearning({ app, account, dense });
  await seedTarot({ server, account, dense });
}
