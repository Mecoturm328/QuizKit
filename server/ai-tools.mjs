// Bank look-up tools for the AI chat (OpenAI-compatible function calling).
//
// The chat used to paste a truncated outline of the bank into the system
// prompt, so the model could only "see" the first few dozen questions of a
// large bank. Instead the model now gets a cheap overview of the whole bank and
// three tools to look anything else up. Everything here is pure: the executors
// work on the rows the request handler already loaded (one bank, one user), so
// no tool argument can reach another bank or another account, and the
// conversation loop takes its model call as a parameter so it can be tested
// without a network or a database.
import { z } from 'zod';
import { isSubjective, labels, types } from './questions.mjs';

// Every size below is bounded because tool results are re-sent with each
// round and the user pays for those tokens.
export const OUTLINE_HEAD_BUDGET = 1500; // first lines of the outline in the prompt
export const MAX_TOOL_ROUNDS = 4; // model turns that may call tools, then one without
export const MAX_CALLS_PER_ROUND = 6; // calls executed per model turn
export const MAX_ECHOED_CALLS = 32; // calls kept from one reply at all
export const TOOL_RESULT_LIMIT = 8000; // characters per tool result
export const TOOL_BUDGET = 20000; // characters of tool results per chat request
export const DETAIL_LIMIT = 4000; // characters per question in get_questions
export const SEARCH_LIMIT = 20;
export const GET_LIMIT = 10;
export const LIST_LIMIT = 100;
export const EXCERPT_LENGTH = 160;
export const LIST_LINE_LENGTH = 60;
export const NO_TOOLS_TTL = 60 * 60 * 1000;
// Below this many characters of budget no lookup is worth running.
const MIN_RESULT = 200;
const fail = (message, status) => Object.assign(new Error(message), {
  status
});

// Cut without splitting a surrogate pair.
export function cut(text, length) {
  if (text.length <= length) return text;
  let end = Math.max(0, length);
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return text.slice(0, end);
}
const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const typeLabel = type => labels[type] ?? String(type);

// One outline line: "12. [单选题] 题干". `limit` shortens the prompt part.
export function outlineLine(index, body, limit = Infinity) {
  const prompt = flat(body?.prompt);
  const shown = prompt.length > limit ? cut(prompt, limit) + '…' : prompt;
  return `${index + 1}. [${typeLabel(body?.type)}] ${shown}`;
}

// A question in full: the assistant is most often asked about the one on
// screen, and the reference answer is what makes its reply useful.
export function questionDetail(row) {
  if (!row) return '';
  const body = row.body;
  const parts = [`题型：${typeLabel(body.type)}`, `题干：${body.prompt}`];
  if (body.options?.length) parts.push('选项：' + body.options.map(o => `${o.id}. ${o.text}`).join('；'));
  if (body.right?.length) parts.push('右侧选项：' + body.right.map(o => `${o.id}. ${o.text}`).join('；'));
  if (body.answer !== null && body.answer !== undefined) parts.push('标准答案：' + JSON.stringify(body.answer));
  if (body.explanation) parts.push('解析：' + body.explanation);
  return parts.join('\n');
}

// The letters the practice screen shows for the options (A, B, C… in display
// order) when they differ from the option ids, e.g. with shuffled options.
// Only a complete, well-formed mapping for this question's options is used.
// Only choice questions show letters; ordering and matching show text.
const LETTERED = ['single', 'multiple', 'boolean'];
export function displayLabels(body, given) {
  const ids = (body?.options ?? []).map(o => o.id);
  if (!LETTERED.includes(body?.type) || !given || typeof given !== 'object' || !ids.length) return null;
  const letters = ids.map(id => given[id]);
  if (Object.keys(given).length !== ids.length || letters.some(l => typeof l !== 'string' || !/^[A-Z]$/.test(l)) || new Set(letters).size !== ids.length) return null;
  return ids.some((id, i) => letters[i] !== id) ? Object.fromEntries(ids.map((id, i) => [id, letters[i]])) : null;
}
const ANSWER_LIMIT = 3000;
// The user's answer in words, with the letters the user saw.
function answerWords(body, answer, shown) {
  // Choice questions with the letter the user saw; ordering and matching by
  // text alone, as on screen.
  const option = id => {
    const found = body.options?.find(o => o.id === id);
    if (!found) return String(id);
    return LETTERED.includes(body.type) ? `${shown?.[id] ?? id}. ${found.text}` : found.text;
  };
  switch (body.type) {
    case 'single':
    case 'boolean':
      return typeof answer === 'string' ? option(answer) : null;
    case 'multiple':
      return Array.isArray(answer) ? answer.length ? answer.map(option).join('；') : '（一个选项都没选）' : null;
    case 'order':
      return Array.isArray(answer) ? answer.map(option).join(' → ') : null;
    case 'blank':
      return Array.isArray(answer) ? answer.map((v, i) => `第 ${i + 1} 空：${String(v ?? '').trim() || '（空）'}`).join('；') : null;
    case 'match':
      return answer && typeof answer === 'object' && !Array.isArray(answer) ? (body.options ?? []).map(o => `${option(o.id)} → ${body.right?.find(r => r.id === answer[o.id])?.text ?? '（未连线）'}`).join('；') : null;
    default:
      return typeof answer === 'string' ? answer.trim() || '（没有文字作答）' : null;
  }
}
// What the user answered on the question on screen and how it was judged: the
// attempt the practice screen is showing (same revision, after any restart),
// or null when there is none. Without it the assistant cannot tell the user
// where they went wrong.
export function attemptDetail(body, attempt, shown = null) {
  if (!body) return '';
  const lines = [];
  if (shown) lines.push(`用户界面上的选项字母和上面的原题不同：${body.options.map(o => `界面上的 ${shown[o.id]} = 原题 ${o.id}`).join('，')}。用户说的字母指界面上的字母，讲解时也用界面上的字母。`);
  if (!attempt) {
    lines.push('用户在练习界面上还没有提交这道题的作答（可能还没做、正在重新作答，或者在等评分），不要假定用户选了什么。');
    return lines.join('\n');
  }
  const words = answerWords(body, attempt.answer, shown);
  const text = words === null ? JSON.stringify(attempt.answer) : words;
  lines.push('用户对这道题的作答（练习界面上正显示的这一次）：' + (text.length > ANSWER_LIMIT ? cut(text, ANSWER_LIMIT) + '…（过长，已截断）' : text));
  const r = attempt.result ?? {};
  if (!isSubjective(body.type)) lines.push(`判分结果：${attempt.correct ? '答对了' : '答错了'}`); else if (r.gradingMethod === 'ai' && r.aiGrading && typeof r.aiGrading.score === 'number') {
    const g = r.aiGrading;
    lines.push(`AI 评分：${g.score}/100（${g.threshold ?? '?'} 分算掌握），${attempt.correct ? '已达到' : '未达到'}`);
    if (g.summary) lines.push('评语：' + cut(String(g.summary), 600));
    if (Array.isArray(g.missingPoints) && g.missingPoints.length) lines.push('遗漏要点：' + cut(g.missingPoints.map(String).join('；'), 600));
  } else lines.push(`用户自评：${attempt.correct ? '已掌握' : '需复习'}`);
  if (Array.isArray(r.submittedImages) && r.submittedImages.length) lines.push(`另附 ${r.submittedImages.length} 张作答图片（这里看不到图片内容）。`);
  lines.push('用户问「我错在哪」「我的答案对不对」时，以这份作答为准，不用让用户再贴一遍答案。');
  return lines.join('\n');
}
function toolDetail(row) {
  const body = row.body;
  const parts = [questionDetail(row)];
  if (body.tag) parts.push('标签：' + body.tag);
  if (body.difficulty) parts.push('难度：' + body.difficulty);
  if (body.promptImages?.length) parts.push(`题干图片：${body.promptImages.length} 张（图片内容无法查看）`);
  const text = parts.join('\n');
  return text.length > DETAIL_LIMIT ? cut(text, DETAIL_LIMIT) + '…（内容过长，已截断）' : text;
}

// The whole bank in a few lines, however large it is: count, types and tags.
// The model uses it to decide what to look up.
export function bankOverview(rows) {
  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const byType = new Map(),
    byTag = new Map();
  for (const row of rows) {
    count(byType, row.body?.type);
    count(byTag, flat(row.body?.tag) || '未分类');
  }
  const lines = [`共 ${rows.length} 题${rows.length ? `，题号 1–${rows.length}` : ''}。`];
  if (byType.size) lines.push('题型：' + [...byType].map(([type, n]) => `${typeLabel(type)} ${n}`).join('、'));
  const tags = [...byTag].sort((a, b) => b[1] - a[1]);
  if (tags.length) {
    const shown = tags.slice(0, 30).map(([tag, n]) => `${cut(tag, 30)} ${n}`).join('、');
    lines.push('标签：' + shown + (tags.length > 30 ? `，另有 ${tags.length - 30} 个较少的标签` : ''));
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Tool definitions (sent to the model) and their argument schemas.

// Models send all sorts of near-misses: numbers as strings, null for an
// omitted field, the Chinese label instead of the type key.
const optionalInt = (min, max) => z.preprocess(v => v === null || v === '' ? undefined : v, z.coerce.number().int().min(min).max(max).optional());
const typeByLabel = Object.fromEntries(Object.entries(labels).map(([key, label]) => [label, key]));
const typeArg = z.preprocess(v => v === null || v === '' ? undefined : typeByLabel[v] ?? v, z.enum(types).optional());
const searchSchema = z.object({
  query: z.string().trim().min(1, '请提供关键词').max(200),
  type: typeArg,
  limit: optionalInt(1, SEARCH_LIMIT)
});
const getSchema = z.object({
  numbers: z.preprocess(v => typeof v === 'number' || typeof v === 'string' ? [v] : v, z.array(z.coerce.number().int().min(1).max(100000)).min(1, '请至少给出一个题号').max(GET_LIMIT, `一次最多查询 ${GET_LIMIT} 道题`))
});
const listSchema = z.object({
  from: z.coerce.number().int().min(1).max(100000),
  to: z.coerce.number().int().min(1).max(100000)
}).refine(v => v.to >= v.from, '结束题号不能小于起始题号');
export const bankTools = [{
  type: 'function',
  function: {
    name: 'search_questions',
    description: '在当前题库中按关键词搜索题目（题干、选项、答案、解析、标签），不区分大小写和全半角。多个关键词用空格分隔，须全部出现。返回题号、题型、标签和摘录，以及匹配总数。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '关键词，多个用空格分隔'
        },
        type: {
          type: 'string',
          enum: types,
          description: '只搜索某一题型（可选）'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: SEARCH_LIMIT,
          description: `最多返回几条，默认 10，最大 ${SEARCH_LIMIT}`
        }
      },
      required: ['query']
    }
  }
}, {
  type: 'function',
  function: {
    name: 'get_questions',
    description: `按题号取当前题库中题目的完整内容：题型、题干、选项、标准答案、解析、标签和难度。一次最多 ${GET_LIMIT} 题，不存在的题号会列在 notFound 里。`,
    parameters: {
      type: 'object',
      properties: {
        numbers: {
          type: 'array',
          items: {
            type: 'integer',
            minimum: 1
          },
          maxItems: GET_LIMIT,
          description: '题号（题目在题库中的顺序，从 1 开始）'
        }
      },
      required: ['numbers']
    }
  }
}, {
  type: 'function',
  function: {
    name: 'list_questions',
    description: `列出当前题库中一段题号范围内的题目（题号、题型、题干开头），一次最多 ${LIST_LIMIT} 题。`,
    parameters: {
      type: 'object',
      properties: {
        from: {
          type: 'integer',
          minimum: 1,
          description: '起始题号（含）'
        },
        to: {
          type: 'integer',
          minimum: 1,
          description: '结束题号（含）'
        }
      },
      required: ['from', 'to']
    }
  }
}];

// ---------------------------------------------------------------------------
// Executors.

// NFKC folds full-width letters and digits to ASCII; lower-casing makes the
// search case-insensitive. Whitespace is left alone so that positions in the
// folded text line up with the original for the excerpt.
const fold = text => String(text ?? '').normalize('NFKC').toLowerCase();
function searchFields(body) {
  const fields = [['题干', body.prompt], ['选项', (body.options ?? []).map(o => `${o.id}. ${o.text}`).join('；')], ['右侧选项', (body.right ?? []).map(o => `${o.id}. ${o.text}`).join('；')]];
  // Fill-in answers are words that may appear nowhere else in the question.
  if (body.type === 'blank' && Array.isArray(body.answer)) fields.push(['答案', body.answer.join('；')]);
  fields.push(['解析', body.explanation], ['标签', body.tag]);
  return fields.map(([label, text]) => {
    const original = String(text ?? '');
    return {
      label,
      original,
      folded: fold(original)
    };
  }).filter(f => f.original);
}
function snippet(text, at, length) {
  const start = Math.max(0, at - Math.floor(length / 3));
  const piece = flat(cut(text.slice(start), length));
  return (start > 0 ? '…' : '') + piece + (start + length < text.length ? '…' : '');
}
function excerpt(fields, keywords) {
  const prompt = fields.find(f => f.label === '题干');
  for (const keyword of keywords) {
    const at = prompt?.folded.indexOf(keyword) ?? -1;
    if (at >= 0) return snippet(prompt.original, at, EXCERPT_LENGTH);
  }
  const head = prompt ? snippet(prompt.original, 0, 60) : '';
  for (const field of fields) {
    if (field === prompt) continue;
    const at = field.folded.indexOf(keywords[0]);
    if (at >= 0) return `${head} ｜${field.label}：${snippet(field.original, at, EXCERPT_LENGTH - 60)}`;
  }
  return head;
}
function search(rows, index, args) {
  const keywords = [...new Set(fold(args.query).split(/\s+/).filter(Boolean))].slice(0, 10);
  const limit = args.limit ?? 10;
  const results = [];
  let total = 0;
  for (const [i, row] of rows.entries()) {
    if (args.type && row.body?.type !== args.type) continue;
    const fields = index(i);
    const haystack = fields.map(f => f.folded).join('\n');
    if (!keywords.every(k => haystack.includes(k))) continue;
    total++;
    if (results.length < limit) results.push({
      number: i + 1,
      type: typeLabel(row.body?.type),
      tag: row.body?.tag || '未分类',
      excerpt: excerpt(fields, keywords)
    });
  }
  return {
    query: args.query,
    total,
    results,
    ...(total > results.length ? {
      note: `共 ${total} 题匹配，只返回前 ${results.length} 题；可加关键词缩小范围`
    } : {}),
    ...(total ? {} : {
      note: '没有匹配的题目'
    })
  };
}
function get(rows, args) {
  const numbers = [...new Set(args.numbers)];
  return {
    questions: numbers.filter(n => n <= rows.length).map(n => ({
      number: n,
      detail: toolDetail(rows[n - 1])
    })),
    notFound: numbers.filter(n => n > rows.length),
    totalInBank: rows.length
  };
}
function list(rows, args) {
  const from = args.from;
  const to = Math.min(args.to, from + LIST_LIMIT - 1, rows.length);
  const lines = [];
  for (let n = from; n <= to; n++) lines.push(outlineLine(n - 1, rows[n - 1].body, LIST_LINE_LENGTH));
  let note;
  if (from > rows.length) note = `题库只有 ${rows.length} 题，没有第 ${from} 题`; else if (args.to > to) note = to === rows.length ? `题库只有 ${rows.length} 题，已列到最后一题` : `一次最多列出 ${LIST_LIMIT} 题，请从第 ${to + 1} 题继续`;
  return {
    totalInBank: rows.length,
    from,
    to: lines.length ? to : null,
    lines,
    ...(note ? {
      note
    } : {})
  };
}

// JSON results are shortened by dropping whole entries from their list (and
// saying so), never by cutting the JSON text in half.
export function fitResult(result, key, limit) {
  let text = JSON.stringify(result);
  if (text.length <= limit) return text;
  const items = [...(result[key] ?? [])];
  while (items.length && text.length > limit) {
    items.pop();
    text = JSON.stringify({
      ...result,
      [key]: items,
      truncated: true,
      note: `结果过长，只返回了前 ${items.length} 项，请缩小范围`
    });
  }
  return text.length <= limit ? text : JSON.stringify({
    error: '结果过长，请缩小查询范围'
  });
}
const errorResult = message => JSON.stringify({
  error: message
});
const issueText = error => error.issues.slice(0, 3).map(i => (i.path.length ? i.path.join('.') + '：' : '') + i.message).join('；');

// Returns execute(name, rawArguments, { maxChars }) → string. It never throws:
// every problem becomes a result the model can read and correct.
export function createBankToolExecutor(rows) {
  const cache = new Map();
  const index = i => {
    if (!cache.has(i)) cache.set(i, searchFields(rows[i].body ?? {}));
    return cache.get(i);
  };
  const handlers = {
    search_questions: {
      schema: searchSchema,
      run: args => search(rows, index, args),
      list: 'results'
    },
    get_questions: {
      schema: getSchema,
      run: args => get(rows, args),
      list: 'questions'
    },
    list_questions: {
      schema: listSchema,
      run: args => list(rows, args),
      list: 'lines'
    }
  };
  return (name, rawArguments, {
    maxChars = TOOL_RESULT_LIMIT
  } = {}) => {
    try {
      const handler = Object.hasOwn(handlers, name) ? handlers[name] : null;
      if (!handler) return errorResult(`没有名为 ${cut(String(name), 40)} 的工具，可用的是 ${Object.keys(handlers).join('、')}`);
      let args = rawArguments;
      if (typeof args === 'string') {
        try {
          args = args.trim() ? JSON.parse(args) : {};
        } catch {
          return errorResult('参数不是有效的 JSON，请按工具定义重新调用');
        }
      }
      if (args === null || args === undefined) args = {};
      if (typeof args !== 'object' || Array.isArray(args)) return errorResult('参数必须是 JSON 对象');
      const parsed = handler.schema.safeParse(args);
      if (!parsed.success) return errorResult('参数无效：' + issueText(parsed.error));
      return fitResult(handler.run(parsed.data), handler.list, maxChars);
    } catch {
      return errorResult('查询失败，请换个方式再试');
    }
  };
}

// ---------------------------------------------------------------------------
// The conversation loop.

function addUsage(total, usage) {
  if (!usage || typeof usage !== 'object') return total;
  const sum = {
    ...(total ?? {})
  };
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    if (Number.isFinite(usage[key])) sum[key] = (sum[key] ?? 0) + usage[key];
  }
  return sum;
}
const noAnswer = () => fail('AI 查询题库后没有给出回答，请换个问法或缩小问题范围后重试', 502);
const textOf = reply => typeof reply.content === 'string' && reply.content.trim() ? reply.content : null;

// complete(messages, { tools, toolChoice }) → { message, content, toolCalls,
// usage } is the only way out. While the model asks for tools, run them and
// call it again; after maxRounds, or once the result budget is spent, make one
// last call with tool_choice "none" so the user always gets an answer.
export async function runToolConversation({
  complete,
  messages,
  tools = bankTools,
  execute,
  maxRounds = MAX_TOOL_ROUNDS,
  budget = TOOL_BUDGET,
  maxCallsPerRound = MAX_CALLS_PER_ROUND,
  resultLimit = TOOL_RESULT_LIMIT
}) {
  const conversation = [...messages];
  let used = 0,
    lookups = 0,
    usage = null,
    round = 0;
  // A failure after the endpoint has already answered with tool calls is not
  // "this server has no function calling" (it obviously has): the caller must
  // not remember it as such. The error carries how far the loop got and what
  // was already spent.
  const call = async (list, options) => {
    try {
      return await complete(list, options);
    } catch (error) {
      if (error && typeof error === 'object') {
        error.toolRounds = round;
        error.usage = usage;
      }
      throw error;
    }
  };
  // Some servers (Ollama's OpenAI endpoint, some proxies) ignore
  // tool_choice:'none' and keep calling tools. Such a reply is never taken as
  // the answer — its text is a preface like 「让我先查一下」 — so the last word
  // goes to one more call that has no tools to call at all.
  const finalAnswer = async () => {
    const reply = await call([...conversation, {
      role: 'user',
      content: '（系统提示：本次提问的题库查询次数已用完，请根据上面已经查到的内容直接回答。）'
    }], {});
    usage = addUsage(usage, reply.usage);
    const text = textOf(reply);
    if (!text) throw noAnswer();
    return text;
  };
  for (;; round++) {
    const last = round >= maxRounds || budget - used < MIN_RESULT;
    const reply = await call(conversation, {
      tools,
      toolChoice: last ? 'none' : 'auto'
    });
    usage = addUsage(usage, reply.usage);
    const calls = Array.isArray(reply.toolCalls) ? reply.toolCalls.slice(0, MAX_ECHOED_CALLS) : [];
    if (!calls.length || last) {
      const text = calls.length ? await finalAnswer() : textOf(reply);
      if (!text) throw noAnswer();
      return {
        text,
        usage,
        lookups,
        rounds: round + 1
      };
    }
    // The assistant turn goes back as returned; only a missing call id is
    // filled in, since every tool message must answer one.
    const echoed = calls.map((call, i) => call?.id ? call : {
      ...call,
      id: `call_${round}_${i}`
    });
    conversation.push({
      ...reply.message,
      role: 'assistant',
      tool_calls: echoed
    });
    for (const [i, call] of echoed.entries()) {
      let content;
      if (i >= maxCallsPerRound) content = errorResult(`一次最多执行 ${maxCallsPerRound} 个查询，这个查询被跳过`); else if (budget - used < MIN_RESULT) content = errorResult('本次提问的查询额度已用完，请根据已查到的内容回答'); else if (call?.type && call.type !== 'function') content = errorResult('不支持的调用类型'); else {
        let result;
        try {
          result = execute(call?.function?.name, call?.function?.arguments, {
            maxChars: Math.min(resultLimit, budget - used)
          });
        } catch {
          result = errorResult('查询失败，请换个方式再试');
        }
        content = typeof result === 'string' ? result : JSON.stringify(result);
        used += content.length;
        lookups++;
      }
      conversation.push({
        role: 'tool',
        tool_call_id: call.id,
        content
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Servers without function calling.

// Older local models and some proxies reject the tools parameter outright.
// Only these statuses mean "the request shape was refused"; 401/403/429/5xx
// are about the key, quota or server and would fail again without tools.
export const shouldRetryWithoutTools = error => [400, 404, 422].includes(error?.upstreamStatus);
export const toolSupportKey = (userId, baseUrl, model) => JSON.stringify([userId, baseUrl, model]);

// Remembers, per user + endpoint + model, that tools were refused, so every
// message does not pay for a failed request first. In-process and bounded.
export function createToolSupportMemo({
  ttlMs = NO_TOOLS_TTL,
  max = 1000,
  now = Date.now
} = {}) {
  const until = new Map();
  return {
    unsupported(key) {
      const expires = until.get(key);
      if (expires === undefined) return false;
      if (expires > now()) return true;
      until.delete(key);
      return false;
    },
    remember(key) {
      until.delete(key);
      until.set(key, now() + ttlMs);
      while (until.size > max) until.delete(until.keys().next().value);
    },
    get size() {
      return until.size;
    }
  };
}

// Tools first; on a refused request shape, once more without tools using the
// fallback messages (built only when needed), and remember that only if that
// retry worked — otherwise the problem was something else.
export async function answerWithBankTools({
  complete,
  memo,
  key,
  messages,
  fallbackMessages,
  ...options
}) {
  const plain = async () => {
    const reply = await complete(fallbackMessages());
    const text = textOf(reply);
    if (!text) throw fail('AI 未返回文本内容，请检查模型是否兼容 Chat Completions', 502);
    return {
      text,
      usage: addUsage(null, reply.usage),
      lookups: 0,
      tools: false
    };
  };
  if (memo?.unsupported(key)) return plain();
  try {
    return {
      ...(await runToolConversation({
        complete,
        messages,
        ...options
      })),
      tools: true
    };
  } catch (error) {
    if (!shouldRetryWithoutTools(error)) throw error;
    const answer = await plain();
    // Only a refusal of the very first request means the endpoint has no
    // function calling. A 400 after it has already returned tool calls is
    // something else — most often the context grew past the model's window
    // once tool results were added — and remembering it would hide every
    // question past the outline for an hour. Answer without tools this time
    // and try tools again next time; count what the tool rounds already cost.
    if (!error.toolRounds) memo?.remember(key);
    return {
      ...answer,
      usage: addUsage(error.usage ?? null, answer.usage)
    };
  }
}
