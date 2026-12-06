import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import RichText from './RichText';
import { Loader2, Pencil, Quote, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import { api } from './api';
import TextArea from './TextArea';
import { createChatStore, pendingThread } from './ai-chat-store.mjs';
import { newAttemptId } from './uuid.mjs';

// One thread per question bank: the user keeps asking as they move between the
// bank's questions, and the server sends the bank's questions along as context.
//
// Laid out as a chat card: the thread scrolls, the box to type in stays pinned
// to the bottom, the student's messages sit on the right and the AI's on the
// left. Above the box, on the right, two shortcuts:
//   quote        — 「引用当前题目」: a chip above the box; the next message is
//                  sent as being about this question (quote.prefix).
//   quickAction  — 「解析当前题目」: sends a ready-made request right away.
//
// Scrolling: opening a thread shows its end. Sending a message brings that
// message to the top of the list and keeps it there when the reply arrives,
// so the reply is read from its beginning instead of from its last line.
// Right after sending there is nothing below the question but the "thinking"
// bubble, too little to scroll it up that far, so an empty spacer at the end
// of the list makes up the difference; it shrinks to nothing once the reply
// is long enough to fill the space itself.
//
// While a reply is on its way the send button turns into 「停止」: the request
// is aborted, the server stops the model and saves nothing, and a typed
// question goes back into the box. Each of the student's own messages has
// 「修改」: it opens the message for editing, and sending it replaces that
// message and everything after it with the new question and a fresh reply.
//
// The draft, the quote, an edit in progress and a reply still on its way live
// in a per-bank store outside the component (ai-chat-store.mjs): closing the
// panel unmounts AIChat, and none of these should be lost with it.
const MAX_MESSAGE = 2000;
const chats = createChatStore();
const request = (body, signal) => api('/ai/chat', {
  method: 'POST',
  body,
  signal
});
// After 「停止」: ?settled waits for a write of this thread still in progress.
const reloader = bankId => () => api('/ai/chat/' + bankId + '?settled').then(data => data.messages);
// Safari reports the Enter that confirms an IME candidate with isComposing
// false and keyCode 229; that Enter must not send or cancel anything.
const composing = e => e.nativeEvent.isComposing || e.keyCode === 229;
export default function AIChat({
  bankId,
  bankName,
  questionId,
  notify,
  quote,
  quickAction,
  attemptId,
  optionLabels
}) {
  const [messages, setMessages] = useState(null);
  const chat = useSyncExternalStore(chats.subscribe, () => chats.get(bankId));
  const {
    draft,
    editing,
    run
  } = chat;
  const sending = Boolean(run);
  // A quote belongs to the question it was taken from.
  const quoted = Boolean(quote) && chat.quotedFor != null && chat.quotedFor === questionId;
  const setDraft = text => chats.update(bankId, {
    draft: text
  });
  const setQuoted = on => chats.update(bankId, {
    quotedFor: on ? questionId ?? null : null
  });
  const [spacer, setSpacer] = useState(0);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const editRef = useRef(null);
  // 'end' to show the end of the thread, a message index to bring that message
  // to the top, null to leave the scroll position alone.
  const anchor = useRef(null);
  useEffect(() => {
    if (!bankId) return undefined;
    let live = true;
    // Reopened while a question is still waiting for its reply: show it
    // waiting, as it was; the reply arrives through onSettle below.
    const waiting = chats.get(bankId).run;
    if (waiting) {
      anchor.current = waiting.index;
      setMessages(pendingThread(waiting));
      return undefined;
    }
    setMessages(null);
    api('/ai/chat/' + bankId).then(data => {
      if (!live) return;
      anchor.current = 'end';
      setMessages(data.messages);
    }).catch(() => {
      if (live) setMessages([]);
    });
    return () => {
      live = false;
    };
  }, [bankId]);
  // Moving to another question drops a quote of the previous one.
  useEffect(() => {
    const quotedFor = chats.get(bankId).quotedFor;
    if (bankId && quotedFor != null && quotedFor !== questionId) chats.update(bankId, {
      quotedFor: null
    });
  }, [bankId, questionId]);
  // Opening a message for editing (or reopening the panel with one open)
  // puts the caret at the end of its text, ready to add to it.
  const editingAt = editing?.at;
  useEffect(() => {
    const box = editRef.current;
    if (!editingAt || !box) return;
    box.focus({
      preventScroll: true
    });
    box.setSelectionRange(box.value.length, box.value.length);
  }, [editingAt, messages === null]);
  // The reply (or the failure) of the question waiting now. The store calls
  // onSettle before it clears `run`; a result that came in between this
  // render and this effect is picked up from run.outcome.
  useEffect(() => {
    if (!run) return undefined;
    const settle = outcome => {
      if (outcome.error) {
        // Back to the thread as it was, at its end (this also drops the
        // spacer that made room for the message that got no reply) — or, for
        // an edit, at the message whose edit box comes back.
        anchor.current = run.edit ? run.index : 'end';
        setMessages(run.previous);
        return;
      }
      // Keep the question at the top while the reply appears under it.
      const last = outcome.messages.map(m => m.role).lastIndexOf('user');
      anchor.current = last >= 0 ? last : null;
      setMessages(outcome.messages);
    };
    if (run.outcome) {
      settle(run.outcome);
      return undefined;
    }
    run.onSettle = settle;
    return () => {
      if (run.onSettle === settle) run.onSettle = null;
    };
  }, [run]);
  useLayoutEffect(() => {
    const list = listRef.current;
    const target = anchor.current;
    if (!list || target === null || !messages) return;
    if (target === 'end') {
      if (spacer) {
        setSpacer(0);
        return;
      }
      list.scrollTop = list.scrollHeight;
      anchor.current = null;
      return;
    }
    const element = list.querySelector(`[data-index="${target}"]`);
    if (!element) return;
    const style = getComputedStyle(list);
    const padding = parseFloat(style.paddingTop) || 0;
    const rowGap = parseFloat(style.rowGap) || 0;
    // Where the message sits in the scrolled content, and how much content
    // there would be without the spacer (which also brings one row gap).
    const top = element.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const content = list.scrollHeight - (spacer ? spacer + rowGap : 0);
    const missing = top - padding + list.clientHeight - content;
    const wanted = missing > rowGap ? Math.ceil(missing - rowGap) : 0;
    if (Math.abs(wanted - spacer) > 1) {
      setSpacer(wanted);
      return;
    }
    list.scrollTop = top - padding;
  }, [messages, sending, spacer]);
  if (!bankId) return null;
  // What the server needs besides the message: where the user is and what
  // the screen shows them.
  // asked: the question the message is about. The answer and the letters on
  // screen belong to the question on screen, so they go only with that one.
  const context = (asked = questionId ?? null) => ({
    bankId,
    questionId: asked,
    // newAttemptId: crypto.randomUUID only exists on HTTPS, and most
    // deployments are http://IP:port.
    clientId: newAttemptId(),
    // The answer on screen, so the AI talks about what the user sees.
    ...(attemptId && asked === questionId ? {
      attemptId
    } : {}),
    // The letters on screen, so 「我选的 B」 means the same option to the AI.
    ...(optionLabels && asked === questionId ? {
      optionLabels
    } : {})
  });
  function send(preset) {
    const typed = preset === undefined;
    const text = (typed ? draft : preset).trim();
    if (!text || sending || !messages) return;
    const message = typed && quoted ? quote.prefix + text : text;
    // The server takes at most MAX_MESSAGE characters, quote included.
    if (message.length > MAX_MESSAGE) {
      notify(`加上引用后超过 ${MAX_MESSAGE} 字，请删减一些，或取消引用。`, 'error');
      return;
    }
    // Show the question straight away and bring it to the top of the list;
    // the server returns the whole thread.
    const started = chats.ask(bankId, {
      body: {
        ...context(),
        message
      },
      previous: messages,
      index: messages.length,
      clear: typed ? {
        draft: '',
        quotedFor: null
      } : {},
      // Not answered (failed, or stopped): a typed question goes back into
      // the box, with its quote, to be edited or sent again.
      restore: typed ? {
        draft: text,
        quotedFor: quoted ? questionId : null
      } : {},
      request,
      notify,
      reload: reloader(bankId)
    });
    if (!started) return;
    anchor.current = started.index;
    setMessages(pendingThread(started));
  }
  function startEdit(m) {
    chats.update(bankId, {
      editing: {
        at: m.at,
        // An edited question is still about the question it was asked on,
        // even if the user has moved on to another one since.
        questionId: m.questionId ?? null,
        text: m.content
      }
    });
  }
  const cancelEdit = () => chats.update(bankId, {
    editing: null
  });
  // Replaces the edited question and everything after it: the server finds it
  // by its timestamp and generates the reply from the conversation before it.
  function sendEdit() {
    const text = editing?.text.trim();
    const index = messages?.findIndex(m => m.role === 'user' && m.at === editing?.at) ?? -1;
    if (!text || sending || index < 0) return;
    const started = chats.ask(bankId, {
      body: {
        ...context(editing.questionId === undefined ? questionId ?? null : editing.questionId),
        message: text,
        editAt: editing.at,
        // What the user saw: refused if another tab has added turns since.
        lastAt: messages.at(-1)?.at ?? null
      },
      previous: messages,
      index,
      clear: {
        editing: null
      },
      restore: {
        editing: {
          ...editing,
          text
        }
      },
      request,
      notify,
      reload: reloader(bankId)
    });
    if (!started) return;
    anchor.current = index;
    setMessages(pendingThread(started));
  }
  async function clear() {
    try {
      const data = await api('/ai/chat/' + bankId, {
        method: 'DELETE'
      });
      anchor.current = null;
      setSpacer(0);
      setMessages(data.messages);
      cancelEdit();
      notify('已清空本题库的对话');
    } catch (error) {
      notify(error.message, 'error');
    }
  }
  const empty = messages && messages.length === 0;
  return <section className="ai-chat">
  <div className="ai-chat-head">
    <p className="ai-chat-scope">对话按题库保存，换题继续同一段上下文；AI 可以查看「{bankName}」里的题目。</p>
    {messages?.length > 0 && <button type="button" className="text-button" disabled={sending} onClick={clear}><Trash2 size={14} />清空对话</button>}
  </div>
  <div className="ai-chat-list" ref={listRef} role="log" aria-live="polite">
    {messages === null ? <div className="ai-chat-loading"><Loader2 size={16} className="spin" />正在载入对话…</div> : empty ? <div className="ai-chat-empty">还没有提问。点输入框右上方的「{quote ? '引用当前题目' : quickAction?.label ?? '解析当前题目'}」，或者直接问「这道题为什么选 B」「这个题库里哪些题考了索引」「帮我总结这章重点」。</div> : messages.map((m, i) => {
        const user = m.role === 'user';
        if (user && editing && m.at === editing.at && !m.pending) {
          const later = messages.length - i - 1;
          return <div key={i} data-index={i} className="ai-chat-message user editing">
          <div className="ai-chat-edit">
            <TextArea ref={editRef} aria-label="修改这条提问" value={editing.text} rows={3} maxLength={MAX_MESSAGE} onChange={e => chats.update(bankId, {
                editing: {
                  ...editing,
                  text: e.target.value
                }
              })} onKeyDown={e => {
                if (composing(e)) return;
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendEdit();
                } else if (e.key === 'Escape') {
                  // Only the edit closes, not the panel around it.
                  e.preventDefault();
                  e.stopPropagation();
                  cancelEdit();
                }
              }} />
            {later > 0 && <p className="ai-chat-edit-note">
              {later === 1 ? '重新生成会替换原来的回答。' : `重新生成会替换这条提问之后的 ${later} 条消息。`}
            </p>}
            <div className="ai-chat-edit-actions">
              <button type="button" className="secondary" onClick={cancelEdit}>取消</button>
              <button type="button" className="primary" disabled={sending || !editing.text.trim()} onClick={sendEdit}><Send size={14} />重新生成</button>
            </div>
          </div>
        </div>;
        }
        return <div key={i} data-index={i} className={'ai-chat-message ' + (user ? 'user' : 'assistant')}>
        {!user && <span className="ai-chat-avatar" aria-label="AI">AI</span>}
        <div className="ai-chat-bubble"><RichText source="ai" text={m.content} /></div>
        {user && m.at && !m.pending && !sending && <button type="button" className="ai-chat-edit-button" aria-label="修改这条提问并重新生成" title="修改后重新生成" onClick={() => startEdit(m)}>
          <Pencil size={13} />
        </button>}
      </div>;
      })}
    {sending && <div className="ai-chat-message assistant pending">
      <span className="ai-chat-avatar" aria-label="AI">AI</span>
      <div className="ai-chat-bubble"><p><Loader2 size={15} className="spin" />正在思考…</p></div>
    </div>}
    {spacer > 0 && <div className="ai-chat-spacer" aria-hidden="true" style={{
        height: spacer
      }} />}
  </div>
  <div className="ai-chat-footer">
    {(quote || quickAction) && <div className="ai-chat-quick">
      {quickAction?.disabled && <span className="ai-chat-quick-hint">{quickAction.hint}</span>}
      <div className="ai-chat-quick-buttons">
        {quote && <button type="button" className="ai-chat-quick-button" aria-pressed={quoted} disabled={sending} onClick={() => {
            setQuoted(!quoted);
            inputRef.current?.focus();
          }}>
          <Quote size={14} />
          引用当前题目
        </button>}
        {quickAction && <button type="button" className="ai-chat-quick-button" disabled={sending || quickAction.disabled} title={quickAction.disabled ? quickAction.hint : undefined} onClick={() => send(quickAction.message)}>
          <Sparkles size={14} />
          {quickAction.label}
        </button>}
      </div>
    </div>}
    {quoted && quote && <div className="ai-chat-quote">
      <Quote size={13} aria-hidden="true" />
      <span className="ai-chat-quote-text">引用：{quote.label}</span>
      <button type="button" className="ai-chat-quote-remove" aria-label="取消引用" disabled={sending} onClick={() => {
          setQuoted(false);
          // The chip (and this button) goes away: keep the keyboard in the box.
          inputRef.current?.focus();
        }}>
        <X size={14} />
      </button>
    </div>}
    <div className="ai-chat-compose">
      <TextArea ref={inputRef} value={draft} rows={2} maxLength={quoted ? MAX_MESSAGE - quote.prefix.length : MAX_MESSAGE} placeholder={quoted ? '就引用的这道题提问，Enter 发送，Shift+Enter 换行' : '就当前题目或整个题库提问，Enter 发送，Shift+Enter 换行'} disabled={sending} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !composing(e)) {
            e.preventDefault();
            void send();
          }
        }} />
      {sending ? <button type="button" className="secondary ai-chat-stop" onClick={() => chats.stop(bankId)}><Square size={13} fill="currentColor" />停止</button> : <button type="button" className="primary" disabled={!messages || !draft.trim()} onClick={() => send()}><Send size={16} />发送</button>}
    </div>
  </div>
 </section>;
}
