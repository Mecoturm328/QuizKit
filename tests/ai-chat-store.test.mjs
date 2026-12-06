import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatStore, EMPTY_CHAT, pendingThread, savedAnyway, unansweredNotice } from '../src/ai-chat-store.mjs';

// AI 解析里比弹窗活得久的状态（见 src/ai-chat-store.mjs 开头）。
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return {
    promise,
    resolve,
    reject
  };
};
const thread = [{
  role: 'user',
  content: '一',
  at: 'a1'
}, {
  role: 'assistant',
  content: '答一',
  at: 'a2'
}];
test('没有记录的题库拿到同一个空状态；草稿按题库分开，组件卸载与否都还在', () => {
  const store = createChatStore();
  assert.equal(store.get('bank-1'), EMPTY_CHAT);
  assert.equal(store.get('bank-1'), store.get('bank-1'), 'useSyncExternalStore 要求同样的状态是同一个引用');
  let calls = 0;
  const off = store.subscribe(() => calls++);
  store.update('bank-1', {
    draft: '还没发的问题'
  });
  off();
  store.update('bank-1', {
    quotedFor: 'q1'
  });
  assert.equal(calls, 1, '取消订阅后不再通知');
  assert.equal(store.get('bank-1').draft, '还没发的问题');
  assert.equal(store.get('bank-1').quotedFor, 'q1');
  assert.equal(store.get('bank-2').draft, '', '别的题库不受影响');
});
test('等回复时显示的对话：新提问接在末尾；修改提问时替换那一条和它之后的消息', () => {
  assert.deepEqual(pendingThread({
    previous: thread,
    index: 2,
    message: '二'
  }), [...thread, {
    role: 'user',
    content: '二',
    pending: true
  }]);
  assert.deepEqual(pendingThread({
    previous: thread,
    index: 0,
    message: '改过的一'
  }), [{
    role: 'user',
    content: '改过的一',
    pending: true
  }]);
});
test('发出时清空输入框；回答到达时先交给挂着的组件，再清掉 run，草稿不放回', async () => {
  const store = createChatStore();
  store.update('b', {
    draft: '问题',
    quotedFor: 'q1'
  });
  const reply = deferred();
  const seen = [];
  const notices = [];
  const run = store.ask('b', {
    body: {
      message: '问题'
    },
    previous: thread,
    index: 2,
    clear: {
      draft: '',
      quotedFor: null
    },
    restore: {
      draft: '问题',
      quotedFor: 'q1'
    },
    request: (body, signal) => {
      seen.push(body.message, signal.aborted);
      return reply.promise;
    },
    notify: (...args) => notices.push(args)
  });
  assert.equal(store.get('b').run, run);
  assert.equal(store.get('b').draft, '');
  assert.equal(store.ask('b', {
    body: {
      message: '再问'
    },
    previous: thread,
    index: 2,
    request: () => assert.fail('同一题库同时只等一个回答')
  }), null);
  let settledWithRun;
  run.onSettle = outcome => {
    settledWithRun = store.get('b').run === run;
    seen.push(outcome.messages.length);
  };
  reply.resolve({
    messages: [...thread, {
      role: 'user',
      content: '问题'
    }, {
      role: 'assistant',
      content: '回答'
    }]
  });
  await settle();
  assert.deepEqual(seen, ['问题', false, 4]);
  assert.equal(settledWithRun, true, '组件先拿到结果，run 才清掉');
  assert.equal(store.get('b').run, null);
  assert.equal(store.get('b').draft, '', '答到了就不放回输入框');
  assert.equal(run.outcome.messages.length, 4, '错过 onSettle 的组件从 run.outcome 补上');
  assert.deepEqual(notices, []);
});
test('停止：断开请求，问题和引用放回输入框，并提示已停止', async () => {
  const store = createChatStore();
  const notices = [];
  let signal;
  store.ask('b', {
    body: {
      message: '问题'
    },
    previous: thread,
    index: 2,
    clear: {
      draft: ''
    },
    restore: {
      draft: '问题',
      quotedFor: 'q1'
    },
    request: (_body, s) => {
      signal = s;
      return new Promise((_resolve, reject) => s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    },
    notify: (...args) => notices.push(args)
  });
  await settle();
  store.stop('b');
  assert.equal(signal.aborted, true);
  await settle();
  assert.equal(store.get('b').run, null);
  assert.equal(store.get('b').draft, '问题');
  assert.equal(store.get('b').quotedFor, 'q1');
  assert.deepEqual(notices, [['已停止生成，问题放回了输入框，可以修改后重新发送']]);
  store.stop('b');
});
test('出错：按服务端的说法提示；快捷按钮发的预设消息不放回输入框', async () => {
  const store = createChatStore();
  const notices = [];
  store.update('b', {
    draft: '用户自己在写的'
  });
  store.ask('b', {
    body: {
      message: '请解析这道题'
    },
    previous: [],
    index: 0,
    request: async () => {
      throw new Error('AI 服务返回 401');
    },
    notify: (...args) => notices.push(args)
  });
  await settle();
  assert.equal(store.get('b').draft, '用户自己在写的', '没有 restore 时不动输入框');
  assert.deepEqual(notices, [['AI 服务返回 401', 'error']]);
  assert.deepEqual(unansweredNotice({
    error: new Error('x'),
    stopped: true
  }, false), ['已停止生成']);
});
test('组件的 onSettle 抛错也要清掉 run，否则这个题库再也发不出问题', async () => {
  const store = createChatStore();
  const run = store.ask('b', {
    body: {
      message: '问题'
    },
    previous: [],
    index: 0,
    request: async () => ({
      messages: []
    })
  });
  run.onSettle = () => {
    throw new Error('render failed');
  };
  const logged = [];
  const original = console.error;
  console.error = error => logged.push(error.message);
  try {
    await settle();
  } finally {
    console.error = original;
  }
  assert.equal(store.get('b').run, null);
  assert.deepEqual(logged, ['render failed']);
});
const abortable = (_body, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
test('停止得太晚（服务端已经存下）：按重新读到的对话显示，不把问题放回输入框', async () => {
  const store = createChatStore();
  const notices = [];
  const settled = [];
  const saved = [...thread, {
    role: 'user',
    content: '问题',
    at: 'a3',
    clientId: 'c-1'
  }, {
    role: 'assistant',
    content: '回答',
    at: 'a4'
  }];
  const run = store.ask('b', {
    body: {
      message: '问题',
      clientId: 'c-1'
    },
    previous: thread,
    index: 2,
    clear: {
      draft: ''
    },
    restore: {
      draft: '问题'
    },
    request: abortable,
    notify: (...args) => notices.push(args),
    reload: async () => saved
  });
  run.onSettle = outcome => settled.push(outcome);
  await settle();
  store.stop('b');
  await settle();
  await settle();
  assert.equal(store.get('b').run, null);
  assert.equal(store.get('b').draft, '', '已经存下的问题不放回输入框，否则再发一次会存两份');
  assert.deepEqual(settled.map(o => [o.error, o.messages?.length]), [[undefined, 4]], '组件按存下的对话显示');
  assert.deepEqual(notices, [['停止前回答已经生成好了，已保留在对话里']]);
});
test('停止后重新读取失败，或读到的对话里没有这一轮：照常当作已停止', async () => {
  for (const reload of [async () => {
    throw new Error('offline');
  }, async () => thread]) {
    const store = createChatStore();
    const notices = [];
    store.ask('b', {
      body: {
        message: '问题',
        clientId: 'c-2'
      },
      previous: thread,
      index: 2,
      restore: {
        draft: '问题'
      },
      request: abortable,
      notify: (...args) => notices.push(args),
      reload
    });
    await settle();
    store.stop('b');
    await settle();
    await settle();
    assert.equal(store.get('b').draft, '问题');
    assert.equal(notices.length, 1);
    assert.match(notices[0][0], /已停止生成/);
  }
});
test('判断「其实已经存下」：只认这一次提问的 clientId；别的页面问了同样的话不算', () => {
  const other = [{
    role: 'user',
    content: '问题',
    at: 'x',
    clientId: 'someone-else'
  }];
  assert.equal(savedAnyway(other, 'mine'), false, '内容一样也不算');
  assert.equal(savedAnyway([...other, {
    role: 'user',
    content: '问题',
    at: 'y',
    clientId: 'mine'
  }], 'mine'), true);
  assert.equal(savedAnyway([{
    role: 'assistant',
    content: '',
    clientId: 'mine'
  }], 'mine'), false);
  assert.equal(savedAnyway([{
    role: 'user',
    content: '问题'
  }], undefined), false, '没有 clientId 时（旧消息）永远不算');
  assert.equal(savedAnyway(null, 'mine'), false);
});
test('修改提问失败或停止：记下是修改，列表回到那条提问（修改框在那里），不是末尾', () => {
  const store = createChatStore();
  const run = store.ask('b', {
    body: {
      message: '改',
      editAt: 'a1'
    },
    previous: thread,
    index: 0,
    request: () => new Promise(() => {})
  });
  assert.equal(run.edit, true);
  assert.equal(store.ask('c', {
    body: {
      message: '新'
    },
    previous: [],
    index: 0,
    request: () => new Promise(() => {})
  }).edit, false);
});
test('服务端返回的不是对话（代理页面之类）：当作出错，不让组件拿着 undefined 去渲染', async () => {
  const store = createChatStore();
  const notices = [];
  const settled = [];
  const run = store.ask('b', {
    body: {
      message: '问题'
    },
    previous: [],
    index: 0,
    restore: {
      draft: '问题'
    },
    request: async () => ({
      error: '服务返回异常'
    }),
    notify: (...args) => notices.push(args)
  });
  run.onSettle = outcome => settled.push(outcome);
  await settle();
  assert.ok(settled[0].error);
  assert.equal(store.get('b').draft, '问题');
  assert.equal(notices[0][1], 'error');
});
