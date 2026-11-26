import { z } from 'zod';
import { pool, transaction } from './db.mjs';
import { publicQuestion, types } from './questions.mjs';
const uuid = z.string().uuid();
const missing = () => Object.assign(new Error('题库或题目不存在'), {
  status: 404
});
export function registerPractice(app) {
  app.get('/api/banks/:id/practice', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const {
      rows: [bank]
    } = await pool.query('SELECT b.id,s.question_id FROM banks b LEFT JOIN bank_practice_positions s ON s.bank_id=b.id WHERE b.id=$1 AND b.user_id=$2', [id, req.user.id]);
    if (!bank) throw missing();
    const {
      rows
    } = await pool.query(`
    SELECT q.*,
           b.name bank_name,
           coalesce(p.bookmarked, false) bookmarked,
           coalesce(p.wrong, false) wrong,
           coalesce(p.streak, 0) streak,
           a.id attempt_id,
           a.answer submitted_answer,
           a.result
      FROM questions q
      JOIN banks b ON b.id = q.bank_id
      LEFT JOIN progress p ON p.question_id = q.id AND p.user_id = $2
      -- The newest attempt that still counts: same question revision, and not
      -- older than a per-type practice restart.
      LEFT JOIN LATERAL (
             SELECT id, answer, result
               FROM attempts
              WHERE question_id = q.id
                AND user_id = $2
                AND coalesce(result->>'revision', '1') = q.revision::text
                AND (p.practice_reset_at IS NULL OR created_at > p.practice_reset_at)
              ORDER BY created_at DESC, id DESC
              LIMIT 1
           ) a ON true
     WHERE b.id = $1
       AND b.user_id = $2
     ORDER BY q.position, q.id`, [id, req.user.id]);
    res.json({
      questionId: bank.question_id,
      questions: rows.map(q => ({
        ...publicQuestion(q),
        bankName: q.bank_name
      })),
      records: Object.fromEntries(rows.filter(q => q.attempt_id).map(q => [q.id, {
        attemptId: q.attempt_id,
        answer: q.submitted_answer,
        result: {
          ...q.result,
          wrong: q.wrong,
          streak: q.streak,
          removed: false
        },
        analysis: null
      }]))
    });
  });
  app.post('/api/banks/:id/practice-restart', async (req, res) => {
    const bankId = uuid.parse(req.params.id),
      {
        type
      } = z.object({
        type: z.enum(types)
      }).parse(req.body);
    const result = await transaction(async c => {
      const {
        rows: [bank]
      } = await c.query('SELECT id FROM banks WHERE id=$1 AND user_id=$2 FOR UPDATE', [bankId, req.user.id]);
      if (!bank) throw missing();
      // Answers and edits lock the question before its progress row. Use the same
      // order, and lock in stable position order when restarting a whole type.
      const {
        rows
      } = await c.query("SELECT id FROM questions WHERE bank_id=$1 AND body->>'type'=$2 ORDER BY position,id FOR UPDATE", [bankId, type]);
      if (!rows.length) throw Object.assign(new Error('这个题库中没有该题型'), {
        status: 400
      });
      const questionIds = rows.map(q => q.id),
        questionId = questionIds[0];
      await c.query(`INSERT INTO progress(user_id,question_id,practice_reset_at)
    SELECT $1,id,clock_timestamp() FROM unnest($2::uuid[]) AS selected(id)
    ON CONFLICT(user_id,question_id) DO UPDATE SET practice_reset_at=excluded.practice_reset_at`, [req.user.id, questionIds]);
      // The reset only hides earlier answers from current practice. Historical
      // attempts, mastery, wrong-list membership, streaks and bookmarks stay intact.
      await c.query(`INSERT INTO bank_practice_positions(bank_id,question_id) VALUES($1,$2)
    ON CONFLICT(bank_id) DO UPDATE SET question_id=excluded.question_id`, [bankId, questionId]);
      return {
        questionIds,
        questionId
      };
    });
    res.json(result);
  });
  app.put('/api/banks/:id/practice-position', async (req, res) => {
    const bankId = uuid.parse(req.params.id),
      {
        questionId
      } = z.object({
        questionId: uuid
      }).parse(req.body);
    const {
      rowCount
    } = await pool.query(`INSERT INTO bank_practice_positions(bank_id,question_id)
   SELECT b.id,q.id FROM banks b JOIN questions q ON q.bank_id=b.id WHERE b.id=$1 AND b.user_id=$2 AND q.id=$3
   ON CONFLICT(bank_id) DO UPDATE SET question_id=excluded.question_id`, [bankId, req.user.id, questionId]);
    if (!rowCount) throw missing();
    res.json({
      ok: true
    });
  });
}
