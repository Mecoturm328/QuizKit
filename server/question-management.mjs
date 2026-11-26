import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { pool, transaction } from './db.mjs';
import { questionSchema, types, isSubjective } from './questions.mjs';
const uuid = z.string().uuid();
const revision = z.number().int().positive();
const fail = (message, status = 400) => Object.assign(new Error(message), {
  status
});
const view = q => ({
  id: q.id,
  bankId: q.bank_id,
  revision: q.revision,
  ...q.body
});
async function bank(c, id, user, lock = false) {
  const {
    rows: [b]
  } = await c.query('SELECT * FROM banks WHERE id=$1 AND user_id=$2' + (lock ? ' FOR UPDATE' : ''), [id, user]);
  if (!b) throw fail('题库不存在', 404);
  return b;
}
async function question(c, id, user, lock = false) {
  const {
    rows: [q]
  } = await c.query('SELECT q.* FROM questions q JOIN banks b ON b.id=q.bank_id WHERE q.id=$1 AND b.user_id=$2' + (lock ? ' FOR UPDATE OF q' : ''), [id, user]);
  if (!q) throw fail('题目不存在', 404);
  return q;
}
function checkRevision(q, value) {
  if (q.revision !== value) throw fail('这道题已在其他页面更新，请重新打开后再操作', 409);
}
function assessment(q) {
  return {
    type: q.type,
    prompt: q.prompt,
    promptImages: q.promptImages || [],
    options: q.options,
    right: q.right,
    answer: q.answer,
    ...(isSubjective(q.type) ? {
      explanation: q.explanation,
      referenceImages: q.referenceImages || []
    } : {})
  };
}
export function registerQuestionManagement(app) {
  app.get('/api/banks/:id/questions', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const {
      search,
      type,
      page,
      pageSize
    } = z.object({
      search: z.string().trim().max(200).default(''),
      type: z.enum(['all', ...types]).default('all'),
      page: z.coerce.number().int().min(1).max(100000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(20)
    }).parse(req.query);
    await bank(pool, id, req.user.id);
    const where = "bank_id=$1 AND ($2='all' OR body->>'type'=$2) AND ($3='' OR strpos(lower(body->>'prompt'),lower($3))>0 OR strpos(lower(body->>'tag'),lower($3))>0)";
    const args = [id, type, search];
    const {
      rows: [{
        total
      }]
    } = await pool.query('SELECT count(*)::int AS total FROM questions WHERE ' + where, args);
    const {
      rows
    } = await pool.query('SELECT * FROM questions WHERE ' + where + ' ORDER BY position,id LIMIT $4 OFFSET $5', [...args, pageSize, (page - 1) * pageSize]);
    res.json({
      items: rows.map(view),
      total,
      page,
      pageSize
    });
  });
  app.get('/api/questions/:id', async (req, res) => res.json(view(await question(pool, uuid.parse(req.params.id), req.user.id))));
  app.post('/api/banks/:id/questions', async (req, res) => {
    const id = uuid.parse(req.params.id),
      body = questionSchema.parse(req.body);
    const q = await transaction(async c => {
      // Lock the bank so simultaneous additions receive distinct positions.
      await bank(c, id, req.user.id, true);
      const {
        rows: [q]
      } = await c.query('INSERT INTO questions(bank_id,position,body) SELECT $1,coalesce(max(position),-1)+1,$2 FROM questions WHERE bank_id=$1 RETURNING *', [id, body]);
      return q;
    });
    res.status(201).json(view(q));
  });
  app.put('/api/questions/:id', async (req, res) => {
    const id = uuid.parse(req.params.id),
      data = z.object({
        revision,
        question: questionSchema
      }).parse(req.body);
    const q = await transaction(async c => {
      const old = await question(c, id, req.user.id, true);
      checkRevision(old, data.revision);
      if (isDeepStrictEqual(old.body, data.question)) return old;
      const {
        rows: [updated]
      } = await c.query('UPDATE questions SET body=$1,revision=revision+1 WHERE id=$2 RETURNING *', [data.question, id]);
      if (!isDeepStrictEqual(assessment(old.body), assessment(data.question))) {
        // Keep historical attempts, bookmarks and wrong-list membership; mastery refers to the new content.
        await c.query('UPDATE progress SET streak=0,last_correct=NULL,last_answered_at=NULL WHERE question_id=$1', [id]);
      }
      return updated;
    });
    res.json(view(q));
  });
  app.delete('/api/questions/:id', async (req, res) => {
    const id = uuid.parse(req.params.id),
      data = z.object({
        revision
      }).parse(req.body);
    await transaction(async c => {
      const q = await question(c, id, req.user.id, true);
      checkRevision(q, data.revision);
      await c.query('DELETE FROM questions WHERE id=$1', [id]);
    });
    res.json({
      ok: true
    });
  });
}
