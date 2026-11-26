import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool } from '../server/db.mjs';
import { imageDocx } from './helpers/image-docx.mjs';
import { newAttemptId } from '../src/uuid.mjs';
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:3001',
  users = [];
async function client() {
  let cookie = '';
  const api = async (url, body, method) => {
    const form = body instanceof FormData;
    const r = await fetch(origin + '/api' + url, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {
        'X-Requested-With': 'clarity',
        ...(!form ? {
          'Content-Type': 'application/json'
        } : {}),
        Cookie: cookie
      },
      body: body ? form ? body : JSON.stringify(body) : undefined
    });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return {
      status: r.status,
      data: await r.json()
    };
  };
  const r = await api('/auth/register', {
    username: 'image_' + randomUUID().slice(0, 8),
    password: 'image-test-password',
    displayName: '图文验证'
  });
  assert.equal(r.status, 201);
  users.push(r.data.id);
  return api;
}
test('图文 Word 上传、预览修正、保存、练习、编辑及导出保留图片与账号隔离', async () => {
  try {
    const a = await client(),
      b = await client();
    const form = new FormData();
    form.append('file', new Blob([await imageDocx({
      malformed: true
    })]), '数学题.docx');
    const extracted = await a('/import/extract', form);
    assert.equal(extracted.status, 200);
    assert.equal(extracted.data.images.length, 4);
    const preview = await a('/import/parse', {
      text: extracted.data.text.replace('答案缺少冒号 A', '答案:A'),
      images: extracted.data.images,
      name: '数学图文题库'
    });
    assert.equal(preview.status, 200);
    const saved = await a('/import/save', preview.data.structured);
    assert.equal(saved.status, 201);
    const bank = saved.data.id;
    const questions = (await a('/questions?bank=' + bank)).data,
      q = questions[0];
    assert.equal(q.promptImages[0].alt, '直角三角形 1');
    assert.equal(q.referenceImages, undefined);
    const answer = await a('/answers', {
      questionId: q.id,
      revision: q.revision,
      attemptId: newAttemptId({
        getRandomValues: v => webcrypto.getRandomValues(v)
      }),
      answer: 'A'
    });
    assert.equal(answer.status, 200);
    assert.equal(answer.data.correct, true);
    assert.equal(answer.data.referenceImages[0].alt, '直角三角形 2');
    await a('/questions/' + q.id + '/bookmark', {
      bookmarked: true
    }, 'PUT');
    const old = (await a('/questions/' + q.id)).data;
    const png = await readFile(new URL('./fixtures/math-triangle-edited.png', import.meta.url));
    const changed = {
      ...old,
      promptImages: [{
        src: 'data:image/png;base64,' + png.toString('base64'),
        alt: '修改后的题干图'
      }]
    };
    const edited = await a('/questions/' + q.id, {
      revision: old.revision,
      question: changed
    }, 'PUT');
    assert.equal(edited.status, 200);
    assert.equal(edited.data.revision, 2);
    const [progress] = (await pool.query('SELECT * FROM progress WHERE question_id=$1', [q.id])).rows;
    assert.equal(progress.last_correct, null);
    assert.equal(progress.streak, 0);
    assert.equal(progress.bookmarked, true);
    assert.equal((await pool.query('SELECT count(*)::int n FROM attempts WHERE question_id=$1', [q.id])).rows[0].n, 1);
    assert.equal((await b('/questions/' + q.id)).status, 404);
    assert.equal((await b('/banks/' + bank + '/export')).status, 404);
    assert.equal((await a('/answers', {
      questionId: q.id,
      revision: 1,
      attemptId: randomUUID(),
      answer: 'A'
    })).status, 409);
    const reopened = (await a('/banks/' + bank + '/practice')).data.questions[0];
    assert.deepEqual(reopened.promptImages, changed.promptImages);
    const exported = (await a('/banks/' + bank + '/export')).data;
    assert.deepEqual(exported.questions[0].promptImages, changed.promptImages);
    assert.equal(exported.questions[0].referenceImages[0].alt, '直角三角形 2');
  } finally {
    await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    await pool.end();
  }
});
