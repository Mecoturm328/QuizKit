import test, { after } from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { pool } from '../server/db.mjs';
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3001';
const users = [];
async function client(username) {
  let cookie = '';
  async function request(path, body, method, signal) {
    const res = await fetch(origin + '/api' + path, {
      signal,
      method: method || (body ? 'POST' : 'GET'),
      headers: {
        'X-Requested-With': 'clarity',
        'Content-Type': 'application/json',
        Cookie: cookie
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return {
      status: res.status,
      data: await res.json()
    };
  }
  const created = await request('/auth/register', {
    username,
    password: 'integration-test-password',
    displayName: '测试用户'
  });
  assert.equal(created.status, 201);
  users.push(created.data.id);
  return request;
}
test('AI 答疑：题库共享上下文、题目随请求发送、跨账号隔离', async () => {
  const seen = [];
  const model = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => raw += chunk);
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      seen.push(body.messages || []);
      res.writeHead(200, {
        'Content-Type': 'application/json'
      });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '模拟回答'
          },
          finish_reason: 'stop'
        }],
        usage: {
          total_tokens: 7
        }
      }));
    });
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    const stamp = Date.now();
    const a = await client('chata' + stamp),
      b = await client('chatb' + stamp);
    await a('/ai/config', {
      baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
      model: 'local-test',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT');
    const banks = (await a('/banks')).data;
    const bank = banks.find(x => x.name === '计算机基础');
    const other = banks.find(x => x.name !== '计算机基础');
    const questions = (await a('/questions?bank=' + bank.id)).data;
    assert.deepEqual((await a('/ai/chat/' + bank.id)).data.messages, [], '新题库应没有历史对话');
    const first = await a('/ai/chat', {
      bankId: bank.id,
      questionId: questions[0].id,
      message: '这道题怎么理解？'
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.messages.length, 2);
    assert.equal(first.data.messages[0].content, '这道题怎么理解？');
    assert.equal(first.data.messages[1].content, '模拟回答');

    // 题库的题目和当前题的标准答案都随请求送达模型
    const system = seen[0].find(m => m.role === 'system').content;
    assert.ok(system.includes('当前题库：计算机基础'));
    assert.equal((system.match(/^\d+\. \[/gm) || []).length, questions.length, '应把题库里全部题目的索引发给模型');
    // 不能只断言出现「标准答案」四个字：提示词模板的「回答要求」里本来就有，
    // 那样即使 questionId 被完全忽略也会通过。
    assert.ok(system.includes('用户正在看的题目'), '当前题目应随请求发送');
    assert.ok(system.includes(questions[0].prompt), '当前题目的题干应出现在提示词里');
    assert.ok(!system.includes('用户当前没有停留在某一道题上'), '带了 questionId 就不该走“没有当前题目”分支');
    assert.ok(system.includes('标准答案：'), '当前题目的标准答案应随请求发送');

    // 换一道题继续提问，仍是同一段上下文
    const second = await a('/ai/chat', {
      bankId: bank.id,
      questionId: questions[1].id,
      message: '那下一题呢？'
    });
    assert.equal(second.data.messages.length, 4, '同题库换题后应接着原对话');
    const history = seen[1].filter(m => m.role !== 'system');
    assert.equal(history.length, 3, '第二轮应带上上一轮的问答');
    // 发给模型的用户消息前附上提问时所看题目的题库题号（练习序号可能和题库题号不同）；
    // 存下来、显示给用户的仍是原话。
    assert.equal(history[0].content, '[提问时在看题库第 1 题] 这道题怎么理解？');
    assert.equal(history[2].content, '[提问时在看题库第 2 题] 那下一题呢？');
    assert.equal(second.data.messages[0].content, '这道题怎么理解？', '存下的消息不带系统附注');

    // 另一个题库是另一段对话
    assert.deepEqual((await a('/ai/chat/' + other.id)).data.messages, [], '不同题库的对话应彼此独立');

    // 跨账号既读不到也写不进
    assert.equal((await b('/ai/chat/' + bank.id)).status, 404);
    assert.equal((await b('/ai/chat', {
      bankId: bank.id,
      message: '偷看'
    })).status, 404);
    assert.equal((await b('/ai/chat/' + bank.id, null, 'DELETE')).status, 404);
    assert.equal((await a('/ai/chat/' + bank.id)).data.messages.length, 4, '他人的失败请求不得改动对话');

    // 清空只影响这一个题库：先给另一个题库也留下对话，再删第一个
    const otherQuestions = (await a('/questions?bank=' + other.id)).data;
    await a('/ai/chat', {
      bankId: other.id,
      questionId: otherQuestions[0]?.id ?? null,
      message: '另一个题库的问题'
    });
    assert.equal((await a('/ai/chat/' + other.id)).data.messages.length, 2);
    assert.deepEqual((await a('/ai/chat/' + bank.id, null, 'DELETE')).data.messages, []);
    assert.deepEqual((await a('/ai/chat/' + bank.id)).data.messages, []);
    assert.equal((await a('/ai/chat/' + other.id)).data.messages.length, 2, '删除一个题库的对话不得影响其他题库');
  } finally {
    model.close();
  }
});
after(async () => {
  for (const id of users) await pool.query('DELETE FROM users WHERE id=$1', [id]);
  await pool.end();
});

// A fake OpenAI-compatible model on a random port. `answer(body)` returns
// [status, json] for each request; every request body is recorded.
async function fakeModel(answer) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => raw += chunk);
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      seen.push(body);
      const [status, json] = answer(body);
      res.writeHead(status, {
        'Content-Type': 'application/json'
      });
      res.end(JSON.stringify(json));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    seen,
    url: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => server.close()
  };
}
const text = content => [200, {
  choices: [{
    message: {
      role: 'assistant',
      content
    },
    finish_reason: 'stop'
  }],
  usage: {
    total_tokens: 5
  }
}];

// 300 questions: the old prompt only carried the first 6000 characters of the
// outline, so question 287 was invisible to the model.
const marker = '专属题干：ＴＣＰ 三次握手的第三步发送什么报文？';
async function bigBank(request) {
  const saved = await request('/import/save', {
    name: 'AI 查询题库测试',
    questions: Array.from({
      length: 300
    }, (_, i) => ({
      type: 'single',
      prompt: i === 286 ? marker : `第 ${i + 1} 题：这是一道用来撑大题库的普通单选题，题干写得稍微长一些以占满索引预算。`,
      options: [{
        id: 'A',
        text: 'ACK'
      }, {
        id: 'B',
        text: 'FIN'
      }],
      answer: 'A',
      explanation: i === 286 ? '第三次握手由客户端发送 ACK。' : '普通解析。'
    }))
  });
  assert.equal(saved.status, 201);
  return saved.data;
}
test('AI 答疑：模型通过工具查到第 287 题，工具消息不进入保存的对话', async () => {
  const model = await fakeModel(body => {
    const results = (body.messages || []).filter(m => m.role === 'tool');
    if (body.tools && !results.length) return [200, {
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_287',
            type: 'function',
            function: {
              name: 'get_questions',
              arguments: '{"numbers":[287]}'
            }
          }]
        },
        finish_reason: 'tool_calls'
      }],
      usage: {
        total_tokens: 3
      }
    }];
    return text('第 287 题考三次握手，第三步发送 ACK。');
  });
  try {
    const a = await client('chattool' + Date.now());
    await a('/ai/config', {
      baseUrl: model.url,
      model: 'tool-model',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT');
    const bank = await bigBank(a);
    const first = await a('/ai/chat', {
      bankId: bank.id,
      message: '第 287 题考的是什么？'
    });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(model.seen.length, 2, '一次查询加一次回答');
    const [ask, answer] = model.seen;
    assert.deepEqual(ask.tools.map(t => t.function.name).sort(), ['get_questions', 'list_questions', 'search_questions']);
    assert.equal(ask.tool_choice, 'auto');
    const system = ask.messages.find(m => m.role === 'system').content;
    assert.ok(system.includes('共 300 题'), '提示词里有整个题库的概况');
    assert.ok(!system.includes(marker), '第 287 题不在提示词里，只能靠查询得到');
    const tool = answer.messages.find(m => m.role === 'tool');
    assert.equal(tool.tool_call_id, 'call_287');
    assert.ok(tool.content.includes(marker), '查询结果应把第 287 题送到模型');
    assert.ok(tool.content.includes('第三次握手由客户端发送 ACK'), '查询结果应带上解析');
    assert.deepEqual(answer.messages.find(m => m.role === 'assistant').tool_calls[0].id, 'call_287');
    assert.equal(first.data.messages.length, 2);
    assert.equal(first.data.messages[1].content, '第 287 题考三次握手，第三步发送 ACK。');
    assert.equal(first.data.messages[1].lookups, 1);
    assert.equal(first.data.usage.total_tokens, 8, '两次调用的用量合计');

    // 保存的对话只有用户和助手的消息
    const stored = (await a('/ai/chat/' + bank.id)).data.messages;
    assert.deepEqual(stored.map(m => m.role), ['user', 'assistant']);
    assert.ok(stored.every(m => !('tool_calls' in m) && !('tool_call_id' in m)));

    // 下一轮带回去的历史也只有 role/content
    await a('/ai/chat', {
      bankId: bank.id,
      message: '那第 1 题呢？'
    });
    const next = model.seen[2].messages.filter(m => m.role !== 'system');
    assert.deepEqual(next.map(m => m.role), ['user', 'assistant', 'user']);
    assert.ok(next.every(m => Object.keys(m).sort().join() === 'content,role'), '历史里不能带工具消息或额外字段');
  } finally {
    model.close();
  }
});
test('AI 答疑：服务不支持 tools 参数时不带工具重试，并在之后直接不带工具', async () => {
  const model = await fakeModel(body => body.tools ? [400, {
    error: {
      message: 'tools not supported'
    }
  }] : text('不带工具的回答'));
  try {
    const a = await client('chatplain' + Date.now());
    await a('/ai/config', {
      baseUrl: model.url,
      model: 'plain-model',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT');
    const bank = await bigBank(a);
    const first = await a('/ai/chat', {
      bankId: bank.id,
      message: '这个题库讲什么？'
    });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.messages[1].content, '不带工具的回答');
    assert.equal(model.seen.length, 2);
    assert.ok(model.seen[0].tools, '先尝试带工具');
    assert.equal(model.seen[1].tools, undefined, '重试不带工具');
    const system = model.seen[1].messages.find(m => m.role === 'system').content;
    assert.match(system, /只列出前 \d+ 题/, '退回的索引要说明只是一部分');
    assert.ok(system.length < 16000, '退回的索引仍受预算约束');

    // 记住这个模型不支持工具，下一条消息不再先失败一次
    const second = await a('/ai/chat', {
      bankId: bank.id,
      message: '再问一次'
    });
    assert.equal(second.status, 200);
    assert.equal(model.seen.length, 3);
    assert.equal(model.seen[2].tools, undefined);
  } finally {
    model.close();
  }
});
test('AI 答疑：看得到练习界面上正显示的作答，乱序时用界面上的字母，不会拿错作答', async () => {
  const model = await fakeModel(() => text('模拟回答'));
  try {
    const stamp = Date.now();
    const a = await client('chatans' + stamp),
      b = await client('chatansb' + stamp);
    for (const who of [a, b]) await who('/ai/config', {
      baseUrl: model.url,
      model: 'local-test',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT');
    const saved = await a('/import/save', {
      name: '作答上下文',
      questions: [{
        type: 'single',
        prompt: '哪个协议面向连接？',
        options: [{
          id: 'A',
          text: 'TCP'
        }, {
          id: 'B',
          text: 'UDP'
        }, {
          id: 'C',
          text: 'IP'
        }],
        answer: 'A',
        explanation: 'TCP 面向连接。'
      }, {
        type: 'short',
        prompt: '简述三次握手。',
        explanation: 'SYN、SYN-ACK、ACK。'
      }]
    });
    const [single, short] = (await a('/banks/' + saved.data.id + '/questions')).data.items;
    const system = () => model.seen.at(-1).messages.find(m => m.role === 'system').content;
    const ask = (who, questionId, extra = {}, bankId = saved.data.id) => who('/ai/chat', {
      bankId,
      questionId,
      message: '我错在哪？',
      ...extra
    });
    const attemptId = crypto.randomUUID();
    assert.equal((await a('/answers', {
      questionId: single.id,
      attemptId,
      revision: 1,
      answer: 'B'
    })).data.correct, false);
    await ask(a, single.id, {
      attemptId
    });
    assert.match(system(), /用户对这道题的作答（练习界面上正显示的这一次）：B\. UDP/);
    assert.match(system(), /判分结果：答错了/);
    // 界面上没有显示作答（错题复习、随机测验从空白开始，再做一次，评分还没回来）：
    // 哪怕存过作答也不附上，免得 AI 讲一个用户看不到的答案
    await ask(a, single.id);
    assert.match(system(), /还没有提交这道题的作答/);
    assert.doesNotMatch(system(), /用户对这道题的作答/);
    // 乱序：界面上 A=原 C、B=原 A、C=原 B，原题 B（UDP）在界面上是 C
    await ask(a, single.id, {
      attemptId,
      optionLabels: {
        A: 'B',
        B: 'C',
        C: 'A'
      }
    });
    assert.match(system(), /界面上的 B = 原题 A/);
    assert.match(system(), /作答.*：C\. UDP/);
    assert.equal((await ask(a, single.id, {
      attemptId,
      optionLabels: {
        A: 'B',
        B: 'B',
        C: 'A'
      }
    })).status, 200, '对不上的字母表直接忽略，不报错');
    assert.doesNotMatch(system(), /选项字母和上面的原题不同/);
    // 主观题：文字作答和自评
    const essay = crypto.randomUUID();
    await a('/answers', {
      questionId: short.id,
      attemptId: essay,
      revision: 1,
      answer: '先发 SYN，再回 ACK',
      selfAssessment: false
    });
    await ask(a, short.id, {
      attemptId: essay
    });
    assert.match(system(), /作答.*先发 SYN，再回 ACK/);
    assert.match(system(), /用户自评：需复习/);
    // 作答 id 和题目对不上：不附上
    await ask(a, short.id, {
      attemptId
    });
    assert.doesNotMatch(system(), /用户对这道题的作答/);
    // 别的账号拿到这个作答 id 也读不到
    assert.equal((await ask(b, single.id, {
      attemptId
    })).status, 404);
    const own = await b('/import/save', {
      name: '别人的题库',
      questions: [{
        type: 'single',
        prompt: '别人的题',
        options: [{
          id: 'A',
          text: '甲'
        }, {
          id: 'B',
          text: '乙'
        }],
        answer: 'A'
      }]
    });
    const [theirs] = (await b('/banks/' + own.data.id + '/questions')).data.items;
    await ask(b, theirs.id, {
      attemptId
    }, own.data.id);
    assert.doesNotMatch(system(), /UDP/);
    assert.match(system(), /还没有提交这道题的作答/);
  } finally {
    model.close();
  }
});
test('AI 答疑：修改提问后重新生成，替换那条提问和之后的对话；找不到那条时 409', async () => {
  let count = 0;
  const model = await fakeModel(() => text('回答' + ++count));
  try {
    const a = await client('chatedit' + Date.now());
    await a('/ai/config', {
      baseUrl: model.url,
      model: 'local-test',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT');
    const bank = (await a('/banks')).data.find(x => x.name === '计算机基础');
    const ask = (message, extra = {}) => a('/ai/chat', {
      bankId: bank.id,
      message,
      ...extra
    });
    await ask('第一问');
    const two = (await ask('第二问')).data.messages;
    assert.deepEqual(two.map(m => m.content), ['第一问', '回答1', '第二问', '回答2']);

    // 改第二问：第一轮留着，第二轮换掉；发给模型的历史只到第一轮。
    // 别的页面在这之后又加了一轮：修改按看到的那段对话来，拒绝而不是把新的一轮一起删掉。
    const stale = await ask('改过的第二问', {
      editAt: two[0].at,
      lastAt: two[1].at
    });
    assert.equal(stale.status, 409);
    assert.match(stale.data.error, /别的页面或设备/);
    assert.equal(model.seen.length, 2, '拒绝时不调用模型');
    const edited = await ask('改过的第二问', {
      editAt: two[2].at,
      lastAt: two[3].at,
      clientId: '11111111-1111-4111-8111-111111111111'
    });
    assert.equal(edited.data.messages[2].clientId, '11111111-1111-4111-8111-111111111111', '停止后靠它认出这一次是否存下');
    assert.equal(edited.status, 200);
    assert.deepEqual(edited.data.messages.map(m => m.content), ['第一问', '回答1', '改过的第二问', '回答3']);
    const sent = model.seen.at(-1).messages.filter(m => m.role !== 'system').map(m => m.content);
    assert.deepEqual(sent, ['第一问', '回答1', '改过的第二问'], '被替换的提问和回答不再发给模型');

    // 改第一问：之后的全部换掉。
    const first = await ask('改过的第一问', {
      editAt: edited.data.messages[0].at,
      lastAt: edited.data.messages[3].at
    });
    assert.deepEqual(first.data.messages.map(m => m.content), ['改过的第一问', '回答4']);
    assert.deepEqual(model.seen.at(-1).messages.filter(m => m.role !== 'system').map(m => m.content), ['改过的第一问']);

    // 那条已经不在了（被替换、清空过）：不动对话。
    const gone = await ask('再改', {
      editAt: two[2].at,
      lastAt: first.data.messages[1].at
    });
    assert.equal(gone.status, 409);
    assert.equal(model.seen.length, 4, '找不到要改的提问时不调用模型');
    assert.deepEqual((await a('/ai/chat/' + bank.id)).data.messages.map(m => m.content), ['改过的第一问', '回答4']);
  } finally {
    model.close();
  }
});
test('AI 答疑：停止生成时断开模型请求，这一轮不保存', async () => {
  let reached;
  const arrived = new Promise(resolve => reached = resolve);
  let closed;
  const upstreamClosed = new Promise(resolve => closed = resolve);
  // 模型一直不回答，直到连接被断开。
  const model = http.createServer((req, res) => {
    req.resume();
    res.on('close', closed);
    reached();
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    const a = await client('chatstop' + Date.now());
    await a('/ai/config', {
      baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
      model: 'local-test',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT');
    const bank = (await a('/banks')).data.find(x => x.name === '计算机基础');
    const stop = new AbortController();
    const pending = a('/ai/chat', {
      bankId: bank.id,
      message: '不想等了'
    }, 'POST', stop.signal);
    await arrived;
    stop.abort();
    await assert.rejects(pending, error => error.name === 'AbortError');
    await upstreamClosed;
    // 服务端处理完中止（写库之前就放弃）后再读。
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.deepEqual((await a('/ai/chat/' + bank.id)).data.messages, [], '停止的提问不进对话');
    assert.deepEqual((await a('/ai/chat/' + bank.id + '?settled')).data.messages, [], '停止后的重新读取同样没有');
  } finally {
    model.closeAllConnections();
    model.close();
  }
});
