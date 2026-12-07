import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { pool } from '../server/db.mjs';
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3001',
  users = [];
const image = {
  src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=',
  alt: '作答图'
};
const rubric = (score = 85) => ({
  gradable: true,
  summary: '要点基本完整',
  criteria: [{
    criterion: '核心概念',
    maxScore: 40,
    score: Math.min(score, 40),
    feedback: '已检查定义'
  }, {
    criterion: '关键特征',
    maxScore: 30,
    score: Math.max(0, Math.min(score - 40, 30)),
    feedback: '已检查特征'
  }, {
    criterion: '完整性',
    maxScore: 30,
    score: Math.max(0, score - 70),
    feedback: '可补充细节'
  }],
  missingPoints: score < 100 ? ['适用条件不够完整'] : [],
  suggestions: ['结合参考答案补充适用条件']
});
async function client(suffix) {
  let cookie = '';
  const request = async (path, body, method) => {
    const r = await fetch(origin + '/api' + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {
        'X-Requested-With': 'clarity',
        'Content-Type': 'application/json',
        Cookie: cookie
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return {
      status: r.status,
      data: await r.json()
    };
  };
  const r = await request('/auth/register', {
    username: 'aigrade' + Date.now() + suffix,
    password: 'grading-test-only'
  });
  assert.equal(r.status, 201);
  users.push(r.data.id);
  return request;
}
const payload = (q, extra = {}) => ({
  questionId: q.id,
  revision: q.revision,
  attemptId: randomUUID(),
  answer: '先需求、再设计和实现，通过阶段评审控制进度。',
  ...extra
});
test('AI 评分：三题型、图片、恢复、幂等、失败回退和并发修改保护', async () => {
  let mode = {},
    calls = [],
    arrived,
    release;
  const mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    calls.push(JSON.parse(raw));
    const current = mode;
    arrived?.();
    if (current.gate) await current.gate;
    res.setHeader('Content-Type', 'application/json');
    if (current.fail) {
      res.writeHead(503);
      res.end('{"error":{"message":"test unavailable"}}');
      return;
    }
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: current.text ?? JSON.stringify(current.rubric ?? rubric())
        },
        finish_reason: 'stop'
      }],
      usage: {
        total_tokens: 200
      }
    }));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const setup = async suffix => {
    const a = await client(suffix);
    assert.equal((await a('/ai/config', {
      baseUrl: `http://127.0.0.1:${mock.address().port}/v1`,
      model: 'mock-vision',
      apiKey: 'mock-only',
      maxTokens: 2048,
      temperature: 0.3
    }, 'PUT')).status, 200);
    const bank = (await a('/import/save', {
      name: 'AI 评分隔离测试',
      questions: ['definition', 'short', 'drawing'].map(type => ({
        type,
        prompt: '瀑布模型 ' + type,
        explanation: '按需求、设计、实现、测试阶段推进，每阶段评审。',
        ...(type === 'drawing' ? {
          referenceImages: [{
            ...image,
            alt: '参考图'
          }]
        } : {})
      }))
    })).data;
    return {
      a,
      bank,
      qs: (await a('/questions?bank=' + bank.id)).data
    };
  };
  const gate = () => {
    let seen;
    const seenPromise = new Promise(resolve => seen = resolve);
    arrived = seen;
    mode = {
      gate: new Promise(resolve => release = resolve)
    };
    return seenPromise;
  };
  try {
    const one = await setup('one'),
      two = await setup('two'),
      three = await setup('three');
    for (const [i, q] of one.qs.entries()) {
      mode = {
        rubric: rubric(i === 0 ? 79 : 85)
      };
      const data = payload(q, i === 2 ? {
          answer: '',
          answerImages: [image]
        } : {}),
        count = calls.length;
      const r = await one.a('/ai/grade', data);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.aiGrading.score, i === 0 ? 79 : 85);
      assert.equal(r.data.correct, i !== 0);
      assert.equal(r.data.wrong, i === 0);
      assert.equal(r.data.selfAssessed, false);
      assert.equal(r.data.gradingMethod, 'ai');
      const replay = await one.a('/ai/grade', data);
      assert.deepEqual(replay.data, r.data);
      assert.equal(calls.length, count + 1);
      const restored = (await one.a('/banks/' + one.bank.id + '/practice')).data.records[q.id];
      assert.equal(restored.result.aiGrading.score, r.data.aiGrading.score);
      assert.equal(restored.answer, data.answer);
      if (i === 2) {
        assert.deepEqual(restored.result.submittedImages, [image]);
        const content = calls.at(-1).messages[1].content;
        assert.match(content[1].text, /参考答案图片/);
        assert.match(content[3].text, /用户作答图片/);
        assert.equal(content.filter(c => c.type === 'image_url').length, 2);
      }
    }
    assert.equal((await one.a('/stats')).data.total, 3);
    mode = {
      rubric: rubric(80)
    };
    for (let i = 0; i < 3; i++) assert.equal((await one.a('/ai/grade', payload(one.qs[0]))).status, 200);
    assert.equal((await one.a('/questions?bank=' + one.bank.id + '&mode=wrong')).data.length, 0);
    let count = calls.length;
    assert.equal((await two.a('/ai/grade', payload(one.qs[0]))).status, 404);
    assert.equal((await two.a('/ai/grade', payload(two.qs[0], {
      revision: 99
    }))).status, 409);
    assert.equal((await two.a('/ai/grade', payload(two.qs[0], {
      answer: ' '
    }))).status, 400);
    assert.equal((await two.a('/ai/grade', payload(two.qs[0], {
      answerImages: [{
        src: 'data:image/png;base64,aGVsbG8='
      }]
    }))).status, 400);
    const objective = (await two.a('/questions')).data.find(q => q.type === 'single');
    assert.equal((await two.a('/ai/grade', payload(objective))).status, 422);
    assert.equal(calls.length, count);
    const retry = payload(two.qs[0]);
    for (const setting of [{
      fail: true
    }, {
      text: '{bad'
    }, {
      rubric: {
        ...rubric(),
        criteria: []
      }
    }, {
      rubric: {
        ...rubric(),
        gradable: false,
        summary: '无法看清图片',
        criteria: []
      }
    }]) {
      mode = setting;
      const r = await two.a('/ai/grade', retry);
      assert(r.status >= 400, JSON.stringify(r));
      assert.equal((await two.a('/stats')).data.total, 0);
      assert.deepEqual((await two.a('/banks/' + two.bank.id + '/practice')).data.records, {});
    }
    mode = {
      rubric: rubric(100)
    };
    assert.equal((await two.a('/ai/grade', retry)).status, 200);
    assert.equal((await two.a('/ai/grade', {
      ...retry,
      answer: '换了答案'
    })).status, 409);
    assert.equal((await two.a('/stats')).data.total, 1);
    const waiting = gate(),
      data = payload(three.qs[0]),
      pending = three.a('/ai/grade', data);
    await waiting;
    assert.equal((await three.a('/ai/grade', data)).status, 409);
    release();
    assert.equal((await pending).status, 200);
    assert.equal((await three.a('/stats')).data.total, 1);
    // Edit reference during an external model call: nothing from that old call is saved.
    const editSeen = gate(),
      editPending = three.a('/ai/grade', payload(three.qs[1]));
    await editSeen;
    const full = (await three.a('/questions/' + three.qs[1].id)).data;
    assert.equal((await three.a('/questions/' + full.id, {
      revision: full.revision,
      question: {
        ...full,
        explanation: '新参考要点'
      }
    }, 'PUT')).status, 200);
    release();
    assert.equal((await editPending).status, 409);
    const resetSeen = gate(),
      resetPending = three.a('/ai/grade', payload(three.qs[2]));
    await resetSeen;
    assert.equal((await three.a('/banks/' + three.bank.id + '/practice-restart', {
      type: 'drawing'
    })).status, 200);
    release();
    assert.equal((await resetPending).status, 409);
    // 错题复习里的重新作答（另一个页面）同样让进行中的评分作废，否则它会在重置之后存下，
    // 下次打开错题复习又显示出来。
    const wrongResetSeen = gate(),
      wrongResetPending = three.a('/ai/grade', payload(three.qs[2]));
    await wrongResetSeen;
    assert.equal((await three.a('/wrong/restart', {
      questionIds: [three.qs[2].id]
    })).status, 200);
    release();
    assert.equal((await wrongResetPending).status, 409);
    const answerSeen = gate(),
      answerPending = three.a('/ai/grade', payload(three.qs[0]));
    await answerSeen;
    assert.equal((await three.a('/answers', {
      ...payload(three.qs[0]),
      selfAssessment: false,
      answerImages: [image]
    })).status, 200);
    release();
    assert.equal((await answerPending).status, 409);
    assert.equal((await three.a('/stats')).data.total, 2);
    const restored = (await three.a('/banks/' + three.bank.id + '/practice')).data.records[three.qs[0].id];
    assert.equal(restored.result.gradingMethod, 'self');
    assert.deepEqual(restored.result.submittedImages, [image]);
    const microSeen = gate(),
      microData = payload(three.qs[2]),
      microPending = three.a('/ai/grade', microData);
    await microSeen;
    await pool.query("UPDATE progress p SET last_answered_at=j.started_at+interval '1 microsecond' FROM ai_grading_jobs j WHERE j.attempt_id=$1 AND p.user_id=j.user_id AND p.question_id=j.question_id", [microData.attemptId]);
    release();
    assert.equal((await microPending).status, 409);
    const noConfig = await client('noconfig'),
      q = (await noConfig('/import/save', {
        name: '无配置',
        questions: [{
          type: 'short',
          prompt: '解释定义',
          explanation: '参考定义'
        }]
      })).data;
    const nq = (await noConfig('/questions?bank=' + q.id)).data[0];
    assert.equal((await noConfig('/ai/grade', payload(nq))).status, 400);
    assert.equal((await noConfig('/stats')).data.total, 0);
    const {
      rows: [jobs]
    } = await pool.query('SELECT count(*)::int n FROM ai_grading_jobs WHERE user_id=ANY($1::uuid[])', [users]);
    assert.equal(jobs.n, 0);
    const unauth = await fetch(origin + '/api/ai/grade', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'clarity'
      },
      body: JSON.stringify(payload(one.qs[0]))
    });
    assert.equal(unauth.status, 401);
  } finally {
    release?.();
    await new Promise(resolve => mock.close(resolve));
    if (users.length) await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await pool.end();
  }
});
