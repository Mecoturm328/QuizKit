import { z } from 'zod';
import { pool, transaction } from './db.mjs';
import { publicQuestion, types } from './questions.mjs';
const uuid = z.string().uuid();
const missing = () => Object.assign(new Error('题库或题目不存在'), {
  status: 404
});
// Whether bookmarked questions count as part of the 错题集: its list, its
// review practice and the counts shown for it (GET /api/questions?mode=wrong,
// GET /api/wrong/practice, GET /api/banks).
export const inWrongSet = user => user.settings?.wrongIncludesBookmarked === true;
// The restored record of one question, in the shape the practice screen keeps.
const restored = q => ({
  attemptId: q.attempt_id,
  answer: q.submitted_answer,
  result: {
    ...q.result,
    wrong: q.wrong,
    streak: q.streak,
    removed: false
  },
  analysis: null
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
      records: Object.fromEntries(rows.filter(q => q.attempt_id).map(q => [q.id, restored(q)]))
    });
  });

  // 错题复习：错题集里的题（可限一个题库），连同每题上次的作答。作答一直保留，直到用户在
  // 错题复习里重新作答（POST /api/wrong/restart 记下 wrong_reset_at）。这个重置点只属于
  // 错题复习：按题库练习看 practice_reset_at，两边互不影响；作答本身是同一份。
  app.get('/api/wrong/practice', async (req, res) => {
    const bank = req.query.bank ? uuid.parse(req.query.bank) : null;
    const {
      rows
    } = await pool.query(`
    SELECT q.*,
           b.name bank_name,
           p.bookmarked,
           p.wrong,
           p.streak,
           a.id attempt_id,
           a.answer submitted_answer,
           a.result
      FROM questions q
      JOIN banks b ON b.id = q.bank_id
      JOIN progress p ON p.question_id = q.id AND p.user_id = $1
      LEFT JOIN LATERAL (
             SELECT id, answer, result
               FROM attempts
              WHERE question_id = q.id
                AND user_id = $1
                AND coalesce(result->>'revision', '1') = q.revision::text
                AND (p.wrong_reset_at IS NULL OR created_at > p.wrong_reset_at)
              ORDER BY created_at DESC, id DESC
              LIMIT 1
           ) a ON true
     WHERE b.user_id = $1
       AND ($2::uuid IS NULL OR b.id = $2)
       AND (p.wrong OR ($3 AND p.bookmarked))
     ORDER BY b.created_at, q.position, q.id
     LIMIT 2000`, [req.user.id, bank, inWrongSet(req.user)]);
    res.json({
      questions: rows.map(q => ({
        ...publicQuestion(q),
        bankName: q.bank_name
      })),
      records: Object.fromEntries(rows.filter(q => q.attempt_id).map(q => [q.id, restored(q)]))
    });
  });
  // 在错题复习里重新作答这些题：之前的作答从错题复习里隐去（历史、错题标记、连续答对、
  // 收藏都不变，按题库练习也不受影响）。按界面上正在复习的题目 id 来，而不是重新算一遍
  // 错题集：复习途中移出的题也照样重置。
  app.post('/api/wrong/restart', async (req, res) => {
    const {
      questionIds
    } = z.object({
      questionIds: z.array(uuid).min(1).max(2000)
    }).parse(req.body);
    const reset = await transaction(async c => {
      // Answers and edits lock the question before its progress row; per-bank
      // restarts lock a bank's questions in position order. Same order here,
      // bank by bank, so the two cannot deadlock.
      const {
        rows
      } = await c.query(`SELECT q.id FROM questions q JOIN banks b ON b.id=q.bank_id
     WHERE b.user_id=$1 AND q.id = ANY($2::uuid[])
     ORDER BY q.bank_id, q.position, q.id FOR UPDATE OF q`, [req.user.id, [...new Set(questionIds)]]);
      if (!rows.length) throw missing();
      const ids = rows.map(q => q.id);
      await c.query(`INSERT INTO progress(user_id,question_id,wrong_reset_at)
    SELECT $1,id,clock_timestamp() FROM unnest($2::uuid[]) AS selected(id)
    ON CONFLICT(user_id,question_id) DO UPDATE SET wrong_reset_at=excluded.wrong_reset_at`, [req.user.id, ids]);
      return ids;
    });
    res.json({
      questionIds: reset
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
