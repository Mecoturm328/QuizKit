import { importSchema, isSubjective } from './questions.mjs';
const typeNames = {
  '单选题': 'single',
  '多选题': 'multiple',
  '判断题': 'boolean',
  '填空题': 'blank',
  '名词解释': 'definition',
  '简答题': 'short',
  '论述题': 'short',
  '画图题': 'drawing',
  '画图与应用题': 'drawing'
};
const problem = message => Object.assign(new Error(message), {
  status: 422
});

// Deliberately strict: never silently discard a malformed question or guess an objective answer.
export function parseQuestionText(text, {
  name = '导入的题库',
  images = []
} = {}) {
  const blocks = [];
  let current = null,
    sectionType;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const section = line.match(/^【?(单选题|多选题|判断题|填空题|名词解释|简答题|画图题|画图与应用题)】?$/);
    if (section) {
      sectionType = typeNames[section[1]];
      continue;
    }
    const start = line.match(/^(\d+)[.．、]\s*(.*)$/);
    if (start) {
      current = {
        number: Number(start[1]),
        lines: [start[2]],
        sectionType
      };
      blocks.push(current);
    } else if (current) current.lines.push(line); else if (!/^【?(?:单选题|多选题|判断题|填空题|名词解释|简答题|画图题|画图与应用题)】?$/.test(line)) throw problem('开头包含无法识别的内容，请保留“1.题干、答案:、解析:”格式');
  }
  if (!blocks.length) throw problem('未找到编号题目，请按“1.题干”开始，每题独立填写“答案:”');
  if (blocks.length > 500) throw problem('一次最多导入 500 道题');
  const questions = blocks.map((block, index) => {
    const fail = message => {
      throw problem(`第 ${block.number} 题：${message}`);
    };
    if (block.number !== index + 1) fail('题号须从 1 开始连续编号；答案内的分点请使用（1）而不是独立题号');
    let prompt = [],
      options = [],
      answers = [],
      explanations = [],
      promptImages = [],
      referenceImages = [],
      part = 'prompt',
      answerSeen = false,
      explanationSeen = false;
    function collectImages(line, kind) {
      return line.replace(/\[(?:图片|参考图):(\d+)\]/g, (_, id) => {
        const img = images[Number(id)];
        if (!img) fail('图片读取失败，请重新上传原 Word 文件');
        if (kind === 'prompt') {
          promptImages.push(img);
          return `【图${promptImages.length}】`;
        }
        referenceImages.push(img);
        return '';
      });
    }
    for (const line of block.lines) {
      const a = line.match(/^(?:参考答案|答案)\s*[:：]\s*(.*)$/);
      if (a) {
        if (answerSeen) fail('存在重复答案字段');
        answerSeen = true;
        part = 'answer';
        answers.push(collectImages(a[1], 'reference'));
        continue;
      }
      const e = line.match(/^(?:解析|答案解析)\s*[:：]\s*(.*)$/);
      if (e) {
        if (!answerSeen || explanationSeen) fail('解析字段顺序或数量不正确');
        explanationSeen = true;
        part = 'explanation';
        explanations.push(collectImages(e[1], 'reference'));
        continue;
      }
      if (part === 'answer') {
        answers.push(collectImages(line, 'reference'));
        continue;
      }
      if (part === 'explanation') {
        explanations.push(collectImages(line, 'reference'));
        continue;
      }
      const o = line.match(/^([A-Z])[.．、]\s*(.+)$/);
      if (o) {
        if (/\[(?:图片|参考图):\d+\]/.test(o[2])) fail('选项图片请放在题干区域，并在选项中用“见图”注明');
        if (/\s+[A-Z][.．、]\s*/.test(o[2])) fail('选项请各占一行');
        options.push({
          id: o[1],
          text: o[2]
        });
        continue;
      }
      if (options.length) fail('选项请各占一行；多行选项请先合并');
      prompt.push(collectImages(line, 'prompt'));
    }
    if (!answerSeen || !answers.join('').trim() && !referenceImages.length) fail('缺少答案，未导入任何题目');
    let stem = prompt.join('\n'),
      answer = answers.join('\n').trim(),
      explanation = explanations.join('\n');
    const marker = stem.match(/^【(?!图\d+】)([^】]+)】\s*/);
    let type = marker ? typeNames[marker[1]] : block.sectionType;
    if (marker && !type) fail('无法识别题型标记');
    if (marker) stem = stem.slice(marker[0].length);
    if (!type) {
      if (options.length) type = /^[A-Z]$/.test(answer) ? 'single' : 'multiple'; else if (/^(正确|错误|对|错|√|×|true|false)$/i.test(answer)) type = 'boolean'; else if (/_{3,}/.test(stem)) type = 'blank'; else if (/^(解释|名词解释[:：]|什么是)[^，,。；;？?\n]{1,35}[。？?]?$/.test(stem)) type = 'definition'; else if (/画(?:出|顶层|子)?(?:.*?)(图|DFD|判定树)|列出有效和无效等价类|边界测试数据|写数据字典|条件组合表/.test(stem)) type = 'drawing'; else type = 'short';
    }
    if (type === 'boolean') {
      if (!/^(正确|错误|对|错|√|×|true|false|A|B)$/i.test(answer)) fail('判断答案应为正确或错误');
      if (!options.length) options = [{
        id: 'A',
        text: '正确'
      }, {
        id: 'B',
        text: '错误'
      }];
      if (!['A', 'B'].includes(answer)) {
        const yes = /^(正确|对|√|true)$/i.test(answer);
        const match = options.find(o => yes ? /^(正确|对|√|true)$/i.test(o.text) : /^(错误|错|×|false)$/i.test(o.text));
        if (!match) fail('判断选项含义不明确');
        answer = match.id;
      }
    } else if (type === 'multiple') {
      if (!/^[A-Z](?:[\s,，、;；]*[A-Z])*$/.test(answer)) fail('多选答案应为选项字母，例如 AC 或 A,C');
      answer = answer.match(/[A-Z]/g);
    } else if (type === 'blank') {
      answer = answer.split(/[;；]/).map(a => a.trim());
      const count = (stem.match(/_{3,}/g) || []).length;
      if (!count && !promptImages.length || count && count !== answer.length) fail('每个空用 ____ 标记，答案按空用分号分隔，同义写法用 | 分隔');
    } else if (isSubjective(type)) {
      if (options.length) fail('主观题不能包含选择项，请核对题型');
      explanation = '参考答案：\n' + (answer || '见参考图。') + (explanation ? '\n\n解析与自评要点：\n' + explanation : '');
      answer = null;
    }
    return {
      type,
      prompt: stem,
      promptImages,
      options,
      answer,
      explanation,
      referenceImages
    };
  });
  const parsed = importSchema.safeParse({
    name: name.slice(0, 100),
    description: '按固定格式直接解析，未调用 AI。请核对题型、题数与答案。',
    questions
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw problem(`第 ${Number(issue.path[1]) + 1} 题：${issue.message}`);
  }
  return parsed.data;
}
export function docxHtmlText(html) {
  // Mammoth emits safe structural HTML; no execution or remote resource fetching is needed.
  return html.replace(/<img\b[^>]*src="quizkit-image-(\d+)"[^>]*>/g, '[图片:$1]').replace(/<img\b[^>]*src="quizkit-reference-(\d+)"[^>]*>/g, '\n[参考图:$1]\n').replace(/<\/(?:p|li|tr|h[1-6])>|<br\s*\/?>/g, '\n').replace(/<[^>]*>/g, '').replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCodePoint(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n))).replace(/&(lt|gt|quot|apos|nbsp|amp);/g, (_, n) => ({
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    amp: '&'
  })[n]);
}
