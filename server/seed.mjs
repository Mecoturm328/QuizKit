const options = (...texts) => texts.map((text, i) => ({
  id: String.fromCharCode(65 + i),
  text
}));
export const seedBanks = [{
  name: '计算机基础',
  description: '把基础知识，变成你的底气。',
  color: 'mint',
  icon: 'monitor',
  questions: [{
    type: 'single',
    prompt: '在关系型数据库中，哪一个关键字用于去除查询结果中的重复记录？',
    options: options('DISTINCT', 'ORDER BY', 'GROUP BY', 'HAVING'),
    answer: 'A',
    explanation: 'DISTINCT 用于去除结果集中重复的行。ORDER BY 负责排序；GROUP BY 负责分组；HAVING 过滤分组结果。\n例如：SELECT DISTINCT city FROM users; 会返回不重复的城市名称。',
    tag: '数据库',
    difficulty: '简单'
  }, {
    type: 'multiple',
    prompt: '以下哪些属于关系型数据库的 ACID 事务特性？',
    options: options('原子性（Atomicity）', '一致性（Consistency）', '可用性（Availability）', '持久性（Durability）'),
    answer: ['A', 'B', 'D'],
    explanation: 'ACID 指原子性、一致性、隔离性、持久性。可用性不是 ACID 中的 A。',
    tag: '数据库'
  }, {
    type: 'boolean',
    prompt: 'HTTPS 在 HTTP 的基础上，使用 TLS 对通信进行加密。',
    options: options('正确', '错误'),
    answer: 'A',
    explanation: 'HTTPS 通过 TLS 提供加密、身份认证和数据完整性保护。',
    tag: '计算机网络',
    difficulty: '简单'
  }, {
    type: 'blank',
    prompt: '在 SQL 中，查询数据使用 ____ 语句，删除表中的记录使用 ____ 语句。',
    answer: ['SELECT', 'DELETE'],
    explanation: 'SELECT 用于检索数据，DELETE 删除记录；DROP 会删除表等数据库对象。填空判分不区分英文字母大小写。',
    tag: '数据库'
  }, {
    type: 'order',
    prompt: '请将 TCP 三次握手的步骤，按发生顺序排列。',
    options: options('服务端发送 SYN + ACK', '客户端发送 ACK', '客户端发送 SYN'),
    answer: ['C', 'A', 'B'],
    explanation: '客户端先发起 SYN，服务端回复 SYN+ACK，客户端再回复 ACK，双方建立连接。',
    tag: '计算机网络'
  }, {
    type: 'match',
    prompt: '将下列数据结构与对应的典型特征连线。',
    options: options('栈（Stack）', '队列（Queue）', '哈希表（Hash Table）'),
    right: options('先进先出', '通过键快速查找', '后进先出'),
    answer: {
      A: 'C',
      B: 'A',
      C: 'B'
    },
    explanation: '栈是后进先出（LIFO），队列是先进先出（FIFO），哈希表通过哈希函数将键映射到存储位置。',
    tag: '数据结构'
  }, {
    type: 'single',
    prompt: '在有序数组中进行二分查找，时间复杂度是多少？',
    options: options('O(1)', 'O(log n)', 'O(n)', 'O(n²)'),
    answer: 'B',
    explanation: '每轮二分查找将候选范围减半，最多进行约 log₂n 次比较。',
    tag: '算法'
  }, {
    type: 'multiple',
    prompt: '以下哪些操作可以降低 SQL 注入风险？',
    options: options('使用参数化查询', '将用户输入直接拼接进 SQL', '使用预编译语句', '以最小权限连接数据库'),
    answer: ['A', 'C', 'D'],
    explanation: '参数化和预编译将数据与 SQL 结构分离。最小权限限制攻击后的影响范围。直接拼接用户输入存在注入风险。',
    tag: '数据库'
  }]
}, {
  name: '英语 · 每日积累',
  description: '一点一滴，拓宽你的表达。',
  color: 'blue',
  icon: 'languages',
  questions: [{
    type: 'single',
    prompt: 'Choose the correct word: She has lived here ____ 2020.',
    options: options('for', 'since', 'during', 'from'),
    answer: 'B',
    explanation: 'since 后接时间起点，for 后接时间段。现在完成时常与 since 2020 搭配。',
    tag: '语法',
    difficulty: '简单'
  }, {
    type: 'blank',
    prompt: 'Complete the sentence: If I ____ you, I would take the opportunity.',
    answer: ['were'],
    explanation: '与现在事实相反的虚拟条件句中，be 动词通常使用 were。',
    tag: '虚拟语气'
  }, {
    type: 'match',
    prompt: '将单词与对应的中文含义连线。',
    options: options('curiosity', 'resilience', 'clarity'),
    right: options('清晰', '好奇心', '韧性'),
    answer: {
      A: 'B',
      B: 'C',
      C: 'A'
    },
    explanation: 'curiosity 指好奇心，resilience 指在困难后恢复的能力，clarity 指清晰。',
    tag: '词汇'
  }, {
    type: 'order',
    prompt: '将词组排列为一个正确的英文句子。',
    options: options('a little', 'every day', 'Learn'),
    answer: ['C', 'A', 'B'],
    explanation: 'Learn a little every day. 每天学一点。',
    tag: '语序'
  }]
}, {
  name: '设计思维',
  description: '理解设计背后，关于人的思考。',
  color: 'peach',
  icon: 'palette',
  questions: [{
    type: 'single',
    prompt: '在界面设计中，提高文字可读性最直接的做法是？',
    options: options('降低文字与背景的对比度', '确保合适的字号和对比度', '为每个段落使用不同字体', '让所有文字加上阴影'),
    answer: 'B',
    explanation: '合适的字号、行距与文字背景对比度是可读性的基础。装饰效果应服务于信息传递。',
    tag: '可访问性',
    difficulty: '简单'
  }, {
    type: 'multiple',
    prompt: '以下哪些做法有助于提升移动端交互体验？',
    options: options('提供足够大的触控区域', '仅通过悬停显示关键操作', '为操作提供清晰反馈', '避免只使用颜色传递状态'),
    answer: ['A', 'C', 'D'],
    explanation: '触摸设备没有可靠的悬停行为。足够大的触控区域、明确反馈和多通道状态提示都能改善体验。',
    tag: '交互设计'
  }, {
    type: 'boolean',
    prompt: '一致的交互模式可以降低用户学习新界面的成本。',
    options: options('正确', '错误'),
    answer: 'A',
    explanation: '一致性帮助用户把已有经验迁移到新功能，减少理解与记忆负担。',
    tag: '设计原则',
    difficulty: '简单'
  }, {
    type: 'order',
    prompt: '将以用户为中心的设计流程按通常顺序排列。',
    options: options('测试与迭代', '理解用户需求', '制作原型', '定义问题'),
    answer: ['B', 'D', 'C', 'A'],
    explanation: '通常先研究需求、定义问题，再将想法制作成原型，通过测试持续迭代。',
    tag: '设计方法'
  }]
}];
export async function seedForUser(client, userId) {
  for (const bank of seedBanks) {
    const result = await client.query('INSERT INTO banks(user_id,name,description,color,icon,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()) RETURNING id', [userId, bank.name, bank.description, bank.color, bank.icon]);
    for (const [position, q] of bank.questions.entries()) await client.query('INSERT INTO questions(bank_id,position,body) VALUES($1,$2,$3)', [result.rows[0].id, position, {
      options: [],
      right: [],
      difficulty: '适中',
      ...q
    }]);
  }
}
