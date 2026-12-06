// AI 解析对话里要比弹窗活得久的状态，按题库分开存：
// - draft / quotedFor：输入框里没发出去的文字和「引用当前题目」。弹窗一关 AIChat 就卸载了，
//   草稿放在组件里会跟着丢；放在这里，关掉再打开（或者离开练习再回来）还在。
// - editing：正在修改的那条提问 { at, text }，同样关掉再打开还在。
// - run：正在等回复的那次提问。关掉弹窗不打断它（服务端照常保存回答）；再打开时接着显示
//   「正在思考」，也还能停止。
// 只存在内存里：刷新页面就没了，和输入框本来的行为一样。
//
// 纯 JS，不碰 React 和 DOM，tests/ai-chat-store.test.mjs 直接测；AIChat.jsx 用
// useSyncExternalStore 订阅。

export const EMPTY_CHAT = Object.freeze({
  draft: '',
  quotedFor: null,
  editing: null,
  run: null
});

/** 等回复时显示的对话：提问之前的消息加上这条提问（修改提问时，它和它之后的消息先拿掉）。 */
export function pendingThread(run) {
  return [...run.previous.slice(0, run.index), {
    role: 'user',
    content: run.message,
    pending: true
  }];
}

/**
 * 停止得太晚：服务端已经存下了这一轮（停止时它正在写库，或者回答已经在路上）。每次提问带
 * 一个浏览器生成的 clientId，服务端和提问一起存下；重新读到的对话里有它，就是这一次存下了。
 * 不按内容比：别的页面问了同样的话，不能当成这一次。
 */
export function savedAnyway(thread, clientId) {
  return Boolean(clientId) && Array.isArray(thread) && thread.some(m => m.role === 'user' && m.clientId === clientId);
}

/** 停止或出错后的提示：问题放回了输入框时说一声，免得用户以为它丢了。 */
export function unansweredNotice(outcome, restored) {
  if (!outcome.stopped) return [outcome.error?.message || '请求失败', 'error'];
  return [restored ? '已停止生成，问题放回了输入框，可以修改后重新发送' : '已停止生成'];
}
export function createChatStore() {
  const chats = new Map();
  const listeners = new Set();
  // 没有记录时返回同一个冻结对象：useSyncExternalStore 要求同样的状态拿到同一个引用。
  const get = bankId => chats.get(bankId) ?? EMPTY_CHAT;
  const update = (bankId, patch) => {
    chats.set(bankId, {
      ...get(bankId),
      ...patch
    });
    for (const listener of listeners) listener();
  };
  const subscribe = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  /**
   * 发出一次提问。同一题库已经在等回复时不发，返回 null。
   * - request(body, signal) → Promise<{ messages }>，signal 用来停止。
   * - previous / index：发出时的对话和这条提问在其中的位置（修改提问时是被替换那条的位置）。
   * - clear：发出时对这个题库状态的改动（清空输入框、关掉修改框）。
   * - restore：没得到回答（出错或停止）时的改动，把问题放回用户打字的地方。
   * - notify(message, tone)：没得到回答时提示。
   * - reload() → Promise<messages>：停止后重新读一次对话。停止可能晚了一步（服务端已经存下），
   *   这时按存下的显示、不把问题放回去，否则页面和服务端对不上：再发一次会存两份，修改框会
   *   指向已被替换的消息。
   * 返回的 run 上，挂着的组件可以设置 onSettle(outcome)：结果到达时先调它（用来更新列表），
   * 再清掉 run。结果也记在 run.outcome 上，给错过 onSettle 的组件补上。
   */
  function ask(bankId, {
    body,
    previous,
    index,
    clear = {},
    restore = {},
    request,
    notify,
    reload
  }) {
    if (get(bankId).run) return null;
    const controller = new AbortController();
    const run = {
      message: body.message,
      // A stopped or failed edit puts the edit box back where it was, so the
      // list goes back to that message rather than to its end.
      edit: Boolean(body.editAt),
      previous,
      index,
      controller,
      outcome: null,
      onSettle: null
    };
    update(bankId, {
      ...clear,
      run
    });
    Promise.resolve().then(() => request(body, controller.signal)).then(data => Array.isArray(data?.messages) ? {
      messages: data.messages
    } : {
      error: new Error('服务返回异常，请稍后重试'),
      stopped: false
    }, error => ({
      error,
      stopped: controller.signal.aborted
    })).then(async outcome => {
      if (!outcome.stopped || !reload) return outcome;
      try {
        const thread = await reload();
        if (savedAnyway(thread, body.clientId)) return {
          messages: thread,
          late: true
        };
      } catch {
        // Could not check: treat it as stopped, as the user asked.
      }
      return outcome;
    }).then(outcome => {
      run.outcome = outcome;
      // A failing component must not leave `run` set: the bank could never
      // ask again until the page is reloaded.
      try {
        run.onSettle?.(outcome);
      } catch (error) {
        console.error(error);
      }
      const restored = Boolean(outcome.error) && Object.keys(restore).length > 0;
      update(bankId, {
        run: null,
        ...(outcome.error ? restore : {})
      });
      if (outcome.error) notify?.(...unansweredNotice(outcome, restored));
      if (outcome.late) notify?.('停止前回答已经生成好了，已保留在对话里');
    });
    return run;
  }

  /** 停止等回复：断开请求，服务端随即停止生成，也不保存这一轮。 */
  function stop(bankId) {
    get(bankId).run?.controller.abort();
  }
  return {
    get,
    update,
    subscribe,
    ask,
    stop
  };
}
