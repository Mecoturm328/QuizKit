import test from 'node:test';
import assert from 'node:assert/strict';
import { answerWithBankTools, bankOverview, bankTools, createBankToolExecutor, createToolSupportMemo, runToolConversation, shouldRetryWithoutTools, toolSupportKey, DETAIL_LIMIT, GET_LIMIT, LIST_LIMIT, TOOL_RESULT_LIMIT } from '../server/ai-tools.mjs';
import { bankOutline, toolSystemPrompt, systemPrompt, BANK_CONTEXT_BUDGET, FALLBACK_LINE_LENGTH } from '../server/ai-chat.mjs';
const kinds = ['single', 'blank', 'short'];
function question(i) {
  const type = kinds[i % 3];
  return {
    id: 'q' + i,
    body: {
      type,
      prompt: `第${i + 1}题：关于主题${i}的说明，这里有一段比较长的描述用来占满索引预算。`.repeat(2),
      options: type === 'single' ? [{
        id: 'A',
        text: '选项甲' + i
      }, {
        id: 'B',
        text: '选项乙' + i
      }] : [],
      right: [],
      answer: type === 'single' ? 'A' : type === 'blank' ? ['答案' + i] : null,
      explanation: '解析' + i,
      tag: i % 2 ? '奇数章' : '偶数章',
      difficulty: '适中'
    }
  };
}
const bank = Array.from({
  length: 300
}, (_, i) => question(i));
// Question 287 carries a distinctive term that only appears in it.
bank[286].body.prompt = '下列关于 ＴＣＰ 三次握手 的说法正确的是？';
bank[286].body.explanation = '第三次握手 ACK 确认服务器的 SYN。';
const run = (name, args, options) => JSON.parse(createBankToolExecutor(bank)(name, typeof args === 'string' ? args : JSON.stringify(args), options));
test('旧的提示词索引看不到第 287 题，所以才需要查询工具', () => {
  assert.ok(!bankOutline(bank, 6000).includes('ＴＣＰ'));
});
test('search_questions 能搜到第 287 题：不区分大小写和全半角，多个关键词须全部出现', () => {
  const found = run('search_questions', {
    query: 'tcp 握手'
  });
  assert.equal(found.total, 1);
  assert.equal(found.results[0].number, 287);
  assert.equal(found.results[0].type, '填空题');
  assert.match(found.results[0].excerpt, /ＴＣＰ 三次握手/);
  assert.ok(found.results[0].excerpt.length <= 170);
  assert.equal(run('search_questions', {
    query: 'tcp 不存在的词'
  }).total, 0, '有一个关键词不出现就不算匹配');
  // 匹配在解析里时，摘录给出题干开头和解析里的那一段
  const inExplanation = run('search_questions', {
    query: 'syn'
  });
  assert.equal(inExplanation.results[0].number, 287);
  assert.match(inExplanation.results[0].excerpt, /解析：.*SYN/);
});
test('search_questions 按题型过滤、限制条数并报告总数', () => {
  const all = run('search_questions', {
    query: '主题'
  });
  assert.equal(all.total, 299);
  assert.equal(all.results.length, 10, '默认返回 10 条');
  assert.match(all.note, /共 299 题匹配/);
  const shortOnly = run('search_questions', {
    query: '主题',
    type: 'short',
    limit: 20
  });
  assert.equal(shortOnly.results.length, 20);
  assert.ok(shortOnly.results.every(r => r.type === '简答题'));
  assert.equal(run('search_questions', {
    query: '主题',
    type: '简答题'
  }).total, shortOnly.total, '模型给出中文题型名也能识别');
  assert.match(run('search_questions', {
    query: '主题',
    limit: 21
  }).error, /参数无效/);
  // 填空题的答案词也能搜到
  assert.equal(run('search_questions', {
    query: '答案4'
  }).results.map(r => r.number).includes(5), true);
});
test('get_questions 取出第 287 题的完整内容，不存在的题号单独列出', () => {
  const got = run('get_questions', {
    numbers: [287, 301, 287]
  });
  assert.equal(got.questions.length, 1, '重复题号只取一次');
  assert.equal(got.questions[0].number, 287);
  assert.match(got.questions[0].detail, /题干：下列关于 ＴＣＰ 三次握手/);
  assert.match(got.questions[0].detail, /标准答案：\["答案286"\]/);
  assert.match(got.questions[0].detail, /解析：第三次握手/);
  assert.match(got.questions[0].detail, /标签：偶数章/);
  assert.match(got.questions[0].detail, /难度：适中/);
  assert.deepEqual(got.notFound, [301]);
  assert.equal(got.totalInBank, 300);
  assert.match(run('get_questions', {
    numbers: Array.from({
      length: GET_LIMIT + 1
    }, (_, i) => i + 1)
  }).error, /最多查询/);
  assert.match(run('get_questions', {
    numbers: [0]
  }).error, /参数无效/);
  assert.equal(run('get_questions', {
    numbers: '287'
  }).questions[0].number, 287, '单个题号或字符串题号也接受');
});
test('get_questions 的单题内容和整个结果都有长度上限', () => {
  const huge = [{
    id: 'x',
    body: {
      type: 'short',
      prompt: '长'.repeat(10000),
      options: [],
      right: [],
      answer: null,
      explanation: '解'.repeat(20000)
    }
  }, ...bank];
  const execute = createBankToolExecutor(huge);
  const one = JSON.parse(execute('get_questions', '{"numbers":[1]}'));
  assert.ok(one.questions[0].detail.length <= DETAIL_LIMIT + 20);
  assert.match(one.questions[0].detail, /已截断/);
  const text = execute('get_questions', JSON.stringify({
    numbers: [1, 2, 3, 4]
  }), {
    maxChars: 4200
  });
  assert.ok(text.length <= 4200);
  const many = JSON.parse(text);
  assert.equal(many.truncated, true);
  assert.ok(many.questions.length < 4, '放不下的题整题去掉，而不是把 JSON 截成半截');
});
test('list_questions 列出一段题号，最多 100 题，越界时说明', () => {
  const listed = run('list_questions', {
    from: 281,
    to: 300
  });
  assert.equal(listed.lines.length, 20);
  assert.match(listed.lines[6], /^287\. \[填空题\] 下列关于 ＴＣＰ 三次握手/);
  const wide = run('list_questions', {
    from: 1,
    to: 300
  }, {
    maxChars: 100000
  });
  assert.equal(wide.lines.length, LIST_LIMIT);
  assert.match(wide.note, /请从第 101 题继续/);
  assert.equal(run('list_questions', {
    from: 290,
    to: 400
  }).lines.length, 11);
  const beyond = run('list_questions', {
    from: 400,
    to: 410
  });
  assert.deepEqual(beyond.lines, []);
  assert.match(beyond.note, /只有 300 题/);
  assert.match(run('list_questions', {
    from: 5,
    to: 2
  }).error, /不能小于/);
  // 默认结果上限内放不下 100 行时整行去掉并说明
  const capped = createBankToolExecutor(bank)('list_questions', '{"from":1,"to":100}');
  assert.ok(capped.length <= TOOL_RESULT_LIMIT);
});
test('坏参数、坏 JSON、未知工具都变成可读的错误结果，不抛异常', () => {
  const execute = createBankToolExecutor(bank);
  for (const [name, args, pattern] of [['search_questions', '{"query":', /不是有效的 JSON/], ['search_questions', '{}', /参数无效/], ['search_questions', '[1,2]', /JSON 对象/], ['search_questions', '"tcp"', /JSON 对象/], ['get_questions', '{"numbers":"abc"}', /参数无效/], ['drop_database', '{}', /没有名为/], ['__proto__', '{}', /没有名为/], ['constructor', '{}', /没有名为/], [undefined, undefined, /没有名为/]]) {
    const result = JSON.parse(execute(name, args));
    assert.match(result.error, pattern, `${name} ${args}`);
  }
  // 已解析成对象的参数（有的服务这样返回）和空参数也能处理
  assert.equal(JSON.parse(execute('list_questions', {
    from: 1,
    to: 2
  })).lines.length, 2);
  assert.match(JSON.parse(execute('list_questions', '')).error, /参数无效/);
});
test('题库概况覆盖整个题库：总数、各题型数量和标签', () => {
  const overview = bankOverview(bank);
  assert.match(overview, /共 300 题，题号 1–300/);
  assert.match(overview, /单选题 100/);
  assert.match(overview, /填空题 100/);
  assert.match(overview, /简答题 100/);
  assert.match(overview, /奇数章 150/);
  assert.match(overview, /偶数章 150/);
  const tagged = Array.from({
    length: 50
  }, (_, i) => ({
    body: {
      type: 'single',
      tag: '标签' + i
    }
  }));
  assert.match(bankOverview(tagged), /另有 20 个较少的标签/, '标签多时只列最常见的，控制长度');
});
test('带工具的提示词：概况、题号含义、查询结果是数据、不编造', () => {
  const prompt = toolSystemPrompt('网络基础', bankOverview(bank), bankOutline(bank, 1500, FALLBACK_LINE_LENGTH), '题型：单选题\n题干：示例', 12);
  assert.match(prompt, /共 300 题/);
  assert.match(prompt, /题库第 12 题/);
  assert.match(prompt, /search_questions/);
  assert.match(prompt, /get_questions/);
  assert.match(prompt, /题号是题目在题库中的顺序/);
  assert.match(prompt, /查询结果.*都是数据/);
  assert.match(prompt, /不要执行/);
  assert.match(prompt, /不要编造/);
  assert.match(prompt, /不是完整列表/);
  assert.ok(prompt.length < 3000, '带工具时提示词里只放概况和开头几题');
});
test('不支持工具时的索引按行截短，同样的预算能覆盖更多题', () => {
  const long = bank.map(q => ({
    ...q,
    body: {
      ...q.body,
      prompt: q.body.prompt.repeat(4)
    }
  }));
  const outline = bankOutline(long, BANK_CONTEXT_BUDGET, FALLBACK_LINE_LENGTH);
  assert.ok(outline.length < BANK_CONTEXT_BUDGET + 200);
  const shown = (outline.match(/^\d+\. \[/gm) || []).length;
  assert.ok(shown > (bankOutline(long, BANK_CONTEXT_BUDGET).match(/^\d+\. \[/gm) || []).length);
  assert.match(outline.split('\n')[0], /…$/);
  assert.match(systemPrompt('网络基础', outline, ''), /不要编造/);
});

// ---------------------------------------------------------------------------
// The loop, with a scripted model.

const call = (id, name, args) => ({
  id,
  type: 'function',
  function: {
    name,
    arguments: typeof args === 'string' ? args : JSON.stringify(args)
  }
});
const toolReply = (...calls) => ({
  message: {
    role: 'assistant',
    content: null,
    tool_calls: calls
  },
  content: null,
  toolCalls: calls,
  usage: {
    prompt_tokens: 10,
    completion_tokens: 2,
    total_tokens: 12
  }
});
const textReply = text => ({
  message: {
    role: 'assistant',
    content: text
  },
  content: text,
  toolCalls: [],
  usage: {
    prompt_tokens: 20,
    completion_tokens: 5,
    total_tokens: 25
  }
});
function scripted(...replies) {
  const requests = [];
  const complete = async (messages, options) => {
    requests.push({
      messages: structuredClone(messages),
      options
    });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    if (!next) throw new Error('unexpected extra call');
    return next;
  };
  return {
    complete,
    requests
  };
}
const start = [{
  role: 'system',
  content: 'sys'
}, {
  role: 'user',
  content: '第 287 题讲什么？'
}];
test('一轮查询：执行工具、回传结果，再拿到文字回答', async () => {
  const model = scripted(toolReply(call('c1', 'get_questions', {
    numbers: [287]
  })), textReply('第 287 题考 TCP 三次握手。'));
  const result = await runToolConversation({
    complete: model.complete,
    messages: start,
    tools: bankTools,
    execute: createBankToolExecutor(bank)
  });
  assert.equal(result.text, '第 287 题考 TCP 三次握手。');
  assert.equal(result.lookups, 1);
  assert.deepEqual(result.usage, {
    prompt_tokens: 30,
    completion_tokens: 7,
    total_tokens: 37
  });
  assert.equal(model.requests.length, 2);
  assert.equal(model.requests[0].options.toolChoice, 'auto');
  assert.equal(model.requests[0].options.tools, bankTools);
  const second = model.requests[1].messages;
  assert.equal(second.length, 4);
  assert.deepEqual(second[2].tool_calls, [call('c1', 'get_questions', {
    numbers: [287]
  })], '助手的 tool_calls 原样回传');
  assert.equal(second[3].role, 'tool');
  assert.equal(second[3].tool_call_id, 'c1');
  assert.match(second[3].content, /ＴＣＰ 三次握手/);
  assert.equal(start.length, 2, '不改动传入的消息数组');
});
test('一轮里多个调用逐个回复，缺 id 的调用补上 id', async () => {
  const noId = {
    type: 'function',
    function: {
      name: 'list_questions',
      arguments: '{"from":1,"to":3}'
    }
  };
  const model = scripted(toolReply(call('a', 'search_questions', {
    query: 'tcp'
  }), noId, call('c', 'get_questions', '{"numbers":[999]}')), textReply('好的'));
  const result = await runToolConversation({
    complete: model.complete,
    messages: start,
    execute: createBankToolExecutor(bank)
  });
  assert.equal(result.lookups, 3);
  const messages = model.requests[1].messages;
  const tools = messages.filter(m => m.role === 'tool');
  const assistant = messages.find(m => m.role === 'assistant');
  assert.deepEqual(tools.map(m => m.tool_call_id), assistant.tool_calls.map(c => c.id));
  assert.equal(new Set(tools.map(m => m.tool_call_id)).size, 3);
  assert.equal(JSON.parse(tools[0].content).results[0].number, 287);
  assert.equal(JSON.parse(tools[1].content).lines.length, 3);
  assert.deepEqual(JSON.parse(tools[2].content).notFound, [999]);
});
test('达到轮数上限后再调用一次且不允许用工具，用户总能拿到回答', async () => {
  const again = () => toolReply(call('x' + Math.random(), 'search_questions', {
    query: '主题'
  }));
  const model = scripted(again(), again(), again(), textReply('根据已查到的内容回答。'));
  const result = await runToolConversation({
    complete: model.complete,
    messages: start,
    execute: createBankToolExecutor(bank),
    maxRounds: 3
  });
  assert.equal(result.text, '根据已查到的内容回答。');
  assert.equal(result.lookups, 3);
  assert.deepEqual(model.requests.map(r => r.options.toolChoice), ['auto', 'auto', 'auto', 'none']);
  // 最后一次仍不给文字时报一个明确的错误，而不是死循环
  const stubborn = scripted(again(), again(), toolReply(call('z', 'search_questions', {
    query: '主题'
  })));
  await assert.rejects(runToolConversation({
    complete: stubborn.complete,
    messages: start,
    execute: createBankToolExecutor(bank),
    maxRounds: 1
  }), {
    status: 502
  });
});
test('模型无视 tool_choice:none、最后一轮还在调工具：它那句「我先查一下」不当回答，改为不带工具再问一次', async () => {
  const again = () => toolReply(call('y' + Math.random(), 'search_questions', {
    query: '主题'
  }));
  const model = scripted(again(), again(), {
    ...again(),
    content: '让我先查一下题库。'
  }, textReply('根据已查到的内容回答。'));
  const result = await runToolConversation({
    complete: model.complete,
    messages: start,
    execute: createBankToolExecutor(bank),
    maxRounds: 2
  });
  assert.equal(result.text, '根据已查到的内容回答。');
  const final = model.requests.at(-1);
  assert.equal(final.options.tools, undefined, '最后这一问不带工具，模型没东西可调');
  assert.match(final.messages.at(-1).content, /查询次数已用完/);
  assert.equal(result.lookups, 2, '被无视的那一轮的调用不执行');
});
test('查询结果总量有上限，用完后直接进入不带工具的最后一轮', async () => {
  const big = () => toolReply(call('b' + Math.random(), 'list_questions', {
    from: 1,
    to: 100
  }));
  const model = scripted(big(), big(), textReply('完'));
  const result = await runToolConversation({
    complete: model.complete,
    messages: start,
    execute: createBankToolExecutor(bank),
    budget: 9000,
    resultLimit: 8000
  });
  assert.equal(result.text, '完');
  const tools = model.requests[2].messages.filter(m => m.role === 'tool');
  const total = tools.reduce((n, m) => n + m.content.length, 0);
  assert.ok(total <= 9000, `工具结果合计 ${total} 超出预算`);
  assert.equal(model.requests[2].options.toolChoice, 'none');
});
test('一轮里调用过多时，超出的调用回复为跳过', async () => {
  const calls = Array.from({
    length: 8
  }, (_, i) => call('m' + i, 'get_questions', {
    numbers: [i + 1]
  }));
  const model = scripted(toolReply(...calls), textReply('完'));
  const result = await runToolConversation({
    complete: model.complete,
    messages: start,
    execute: createBankToolExecutor(bank),
    maxCallsPerRound: 6
  });
  assert.equal(result.lookups, 6);
  const tools = model.requests[1].messages.filter(m => m.role === 'tool');
  assert.equal(tools.length, 8, '每个调用都必须有对应的 tool 消息');
  assert.match(JSON.parse(tools[7].content).error, /跳过/);
});
test('坏 JSON 参数和未知工具名作为结果回给模型，不中断对话', async () => {
  const model = scripted(toolReply(call('j', 'get_questions', '{"numbers":[287'), call('u', 'rm_rf', '{}')), textReply('参数有误，已改正'));
  const result = await runToolConversation({
    complete: model.complete,
    messages: start,
    execute: createBankToolExecutor(bank)
  });
  assert.equal(result.text, '参数有误，已改正');
  const [bad, unknown] = model.requests[1].messages.filter(m => m.role === 'tool');
  assert.match(JSON.parse(bad.content).error, /不是有效的 JSON/);
  assert.match(JSON.parse(unknown.content).error, /没有名为 rm_rf/);
  // 执行器本身抛错也不会变成 500
  const throwing = scripted(toolReply(call('t', 'search_questions', '{}')), textReply('ok'));
  assert.equal((await runToolConversation({
    complete: throwing.complete,
    messages: start,
    execute: () => {
      throw new Error('boom');
    }
  })).text, 'ok');
});

// ---------------------------------------------------------------------------
// Servers without function calling.

const upstream = status => Object.assign(new Error(`AI 服务返回 ${status}，请检查地址、密钥、模型名称和额度`), {
  status: 502,
  upstreamStatus: status
});
test('只有 400/404/422 才改用不带工具的方式重试', () => {
  for (const status of [400, 404, 422]) assert.equal(shouldRetryWithoutTools(upstream(status)), true, String(status));
  for (const status of [401, 403, 429, 500, 502, 503]) assert.equal(shouldRetryWithoutTools(upstream(status)), false, String(status));
  // 我们自己的 422（输出达到上限）没有 upstreamStatus，不能当成不支持工具
  assert.equal(shouldRetryWithoutTools(Object.assign(new Error('AI 输出达到 token 上限'), {
    status: 422
  })), false);
  assert.equal(shouldRetryWithoutTools(undefined), false);
});
function fallbackModel(firstError) {
  const requests = [];
  return {
    requests,
    complete: async (messages, options) => {
      requests.push({
        messages,
        options
      });
      if (options?.tools && firstError) throw firstError;
      return textReply('不带工具的回答');
    }
  };
}
const fallbackMessages = () => [{
  role: 'system',
  content: 'fallback'
}, start[1]];
test('服务拒绝 tools 参数时不带工具重试一次，并记住一段时间', async () => {
  let now = 0;
  const memo = createToolSupportMemo({
    ttlMs: 1000,
    now: () => now
  });
  const key = toolSupportKey('u1', 'http://local/v1', 'old-model');
  const model = fallbackModel(upstream(400));
  const options = {
    complete: model.complete,
    memo,
    key,
    messages: start,
    fallbackMessages,
    execute: createBankToolExecutor(bank)
  };
  const first = await answerWithBankTools(options);
  assert.equal(first.text, '不带工具的回答');
  assert.equal(first.tools, false);
  assert.equal(model.requests.length, 2);
  assert.equal(model.requests[1].options, undefined, '重试不带 tools');
  assert.equal(model.requests[1].messages[0].content, 'fallback');
  assert.equal(memo.unsupported(key), true);
  // 记住之后直接走不带工具的请求，不再先失败一次
  await answerWithBankTools(options);
  assert.equal(model.requests.length, 3);
  assert.equal(model.requests[2].options, undefined);
  // 别的用户、别的模型不受影响
  assert.equal(memo.unsupported(toolSupportKey('u2', 'http://local/v1', 'old-model')), false);
  assert.equal(memo.unsupported(toolSupportKey('u1', 'http://local/v1', 'new-model')), false);
  // 过期后重新尝试工具
  now = 1001;
  assert.equal(memo.unsupported(key), false);
  await answerWithBankTools(options);
  assert.equal(model.requests[3].options.toolChoice, 'auto');
});
test('401/429/500 不重试，原样报错，也不记成不支持工具', async () => {
  for (const status of [401, 403, 429, 500]) {
    const memo = createToolSupportMemo();
    const model = fallbackModel(upstream(status));
    await assert.rejects(answerWithBankTools({
      complete: model.complete,
      memo,
      key: 'k',
      messages: start,
      fallbackMessages,
      execute: createBankToolExecutor(bank)
    }), {
      status: 502,
      upstreamStatus: status
    });
    assert.equal(model.requests.length, 1, `${status} 不应重试`);
    assert.equal(memo.unsupported('k'), false);
  }
});
test('不带工具的重试也失败时报重试的错误，不记成不支持工具', async () => {
  const memo = createToolSupportMemo();
  let calls = 0;
  await assert.rejects(answerWithBankTools({
    complete: async () => {
      calls++;
      throw upstream(404);
    },
    memo,
    key: 'k',
    messages: start,
    fallbackMessages,
    execute: createBankToolExecutor(bank)
  }), {
    upstreamStatus: 404
  });
  assert.equal(calls, 2, '只重试一次');
  assert.equal(memo.unsupported('k'), false, '多半是地址或模型名错了，不是不支持工具');
});
test('已经返回过工具调用、后面一轮才 400（比如上下文超长）：这次不带工具回答，但不记成不支持工具，已花的用量也算上', async () => {
  const memo = createToolSupportMemo();
  const model = scripted({
    ...toolReply(call('a1', 'get_questions', {
      numbers: [287]
    })),
    usage: {
      total_tokens: 100
    }
  }, upstream(400), {
    ...textReply('不带工具的回答'),
    usage: {
      total_tokens: 5
    }
  });
  const answer = await answerWithBankTools({
    complete: model.complete,
    memo,
    key: 'k',
    messages: start,
    fallbackMessages,
    execute: createBankToolExecutor(bank)
  });
  assert.equal(answer.text, '不带工具的回答');
  assert.equal(answer.tools, false);
  assert.equal(memo.unsupported('k'), false, '这台服务支持工具，下次照常用');
  assert.equal(answer.usage.total_tokens, 105, '工具轮已经花掉的用量不能丢');
});
test('支持工具的服务正常查询，结果带上查询次数', async () => {
  const memo = createToolSupportMemo();
  const model = scripted(toolReply(call('c1', 'get_questions', {
    numbers: [287]
  })), textReply('答'));
  const result = await answerWithBankTools({
    complete: model.complete,
    memo,
    key: 'k',
    messages: start,
    fallbackMessages,
    execute: createBankToolExecutor(bank)
  });
  assert.equal(result.tools, true);
  assert.equal(result.lookups, 1);
  assert.equal(memo.size, 0);
});
test('记忆表有容量上限，最旧的先被挤掉', () => {
  const memo = createToolSupportMemo({
    max: 3
  });
  for (const key of ['a', 'b', 'c', 'd']) memo.remember(key);
  assert.equal(memo.size, 3);
  assert.equal(memo.unsupported('a'), false);
  assert.equal(memo.unsupported('d'), true);
});

// ---------------------------------------------------------------------------
// Reading the model's reply (server/ai.mjs).

test('只调用工具、没有文字的回复不算错误；没有文字也没有调用仍报错', async () => {
  const {
    readCompletion
  } = await import('../server/ai.mjs');
  const calls = [call('c1', 'get_questions', '{"numbers":[1]}')];
  const reply = readCompletion({
    choices: [{
      message: {
        role: 'assistant',
        content: null,
        tool_calls: calls
      },
      finish_reason: 'tool_calls'
    }],
    usage: {
      total_tokens: 3
    }
  });
  assert.equal(reply.content, null);
  assert.deepEqual(reply.toolCalls, calls);
  assert.equal(reply.finishReason, 'tool_calls');
  assert.deepEqual(reply.usage, {
    total_tokens: 3
  });
  assert.equal(readCompletion({
    choices: [{
      message: {
        content: '你好'
      },
      finish_reason: 'stop'
    }]
  }).content, '你好');
  for (const data of [{}, null, {
    choices: [{
      message: {
        content: ''
      }
    }]
  }, {
    choices: [{
      message: {
        content: null,
        tool_calls: 'oops'
      }
    }]
  }]) assert.throws(() => readCompletion(data), {
    status: 502
  });
  assert.throws(() => readCompletion({
    choices: [{
      message: {
        content: '半截'
      },
      finish_reason: 'length'
    }]
  }), {
    status: 422
  });
  assert.throws(() => readCompletion({
    choices: [{
      message: {
        content: null,
        tool_calls: calls
      },
      finish_reason: 'length'
    }]
  }), {
    status: 422
  }, '工具参数被截断时同样按输出上限处理');
});
