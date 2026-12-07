import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { pool, transaction } from './db.mjs';
import { callAI } from './ai.mjs';
import { isSubjective, nextProgress } from './questions.mjs';
import { gradingRequestSchema, gradingPrompt, gradingContent, parseGrading } from './grading-rubric.mjs';
const fail = (message, status = 409) => Object.assign(new Error(message), {
  status
});
async function question(c, id, user, lock = false) {
  const {
    rows: [q]
  } = await c.query('SELECT q.* FROM questions q JOIN banks b ON b.id=q.bank_id WHERE q.id=$1 AND b.user_id=$2' + (lock ? ' FOR SHARE OF q' : ''), [id, user]);
  if (!q) throw fail('题目不存在', 404);
  return q;
}
function existingResult(existing, data, user) {
  if (!existing) return null;
  if (existing.user_id !== user || existing.question_id !== data.questionId || existing.result.gradingMethod !== 'ai' || existing.result.revision !== data.revision || existing.answer !== data.answer || !isDeepStrictEqual(existing.result.submittedImages || [], data.answerImages)) throw fail('该答题请求已使用，请重新作答');
  return existing.result;
}
export function registerAIGrading(app, limit) {
  app.post('/api/ai/grade', limit, async (req, res) => {
    const data = gradingRequestSchema.parse(req.body),
      user = req.user.id;
    const q = await question(pool, data.questionId, user);
    if (q.revision !== data.revision) throw fail('题目已更新，请退出并重新开始练习');
    if (!isSubjective(q.body.type)) throw fail('AI 评分仅支持名词解释、简答和画图题', 422);
    const {
      rows: [existing]
    } = await pool.query('SELECT * FROM attempts WHERE id=$1', [data.attemptId]);
    const cached = existingResult(existing, data, user);
    if (cached) return res.json(cached);
    const fingerprint = createHash('sha256').update(JSON.stringify(data)).digest('hex'),
      token = randomUUID();
    const {
      rows: [job]
    } = await pool.query(`INSERT INTO ai_grading_jobs(attempt_id,user_id,question_id,request_hash,token) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT(attempt_id) DO UPDATE SET token=excluded.token,started_at=clock_timestamp()
   WHERE ai_grading_jobs.user_id=excluded.user_id AND ai_grading_jobs.question_id=excluded.question_id AND ai_grading_jobs.request_hash=excluded.request_hash AND ai_grading_jobs.started_at<clock_timestamp()-interval '3 minutes'
   RETURNING *`, [data.attemptId, user, q.id, fingerprint, token]);
    if (!job) throw fail('这次评分正在处理中或请求已变更，请稍后重试；修改答案后请重新提交');
    try {
      const {
        rows: [finished]
      } = await pool.query('SELECT * FROM attempts WHERE id=$1', [data.attemptId]);
      const saved = existingResult(finished, data, user);
      if (saved) return res.json(saved);
      // No transaction or question lock is held while waiting for the model.
      const {
        rows: [p0]
      } = await pool.query('SELECT practice_reset_at FROM progress WHERE user_id=$1 AND question_id=$2', [user, q.id]);
      const resetAt = p0?.practice_reset_at?.toISOString() ?? null;
      const response = await callAI(user, [{
        role: 'system',
        content: gradingPrompt
      }, {
        role: 'user',
        content: gradingContent(q.body, data.answer, data.answerImages)
      }], {
        json: true,
        temperature: 0.1
      });
      const grading = {
        ...parseGrading(response.text),
        model: response.model,
        usage: response.usage,
        gradedAt: new Date().toISOString()
      };
      const result = await transaction(async c => {
        const current = await question(c, q.id, user, true);
        if (current.revision !== q.revision || JSON.stringify(current.body) !== JSON.stringify(q.body)) throw fail('评分期间题目或参考答案已更新，请重新作答');
        await c.query('INSERT INTO progress(user_id,question_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [user, q.id]);
        const {
          rows: [p]
        } = await c.query('SELECT * FROM progress WHERE user_id=$1 AND question_id=$2 FOR UPDATE', [user, q.id]);
        const {
          rows: [prior]
        } = await c.query('SELECT * FROM attempts WHERE id=$1', [data.attemptId]);
        const replay = existingResult(prior, data, user);
        if (replay) return replay;
        const {
          rows: [active]
        } = await c.query(`SELECT j.token,p.last_answered_at>j.started_at AS newer_answer,p.practice_reset_at>j.started_at AS newer_reset,
            p.wrong_reset_at>j.started_at AS newer_wrong_reset
     FROM ai_grading_jobs j JOIN progress p ON p.user_id=j.user_id AND p.question_id=j.question_id
     WHERE j.attempt_id=$1 FOR UPDATE OF j`, [data.attemptId]);
        if (active?.token !== token) throw fail('评分请求已过期，请重试');
        // Compare inside PostgreSQL to retain microseconds; JavaScript Date truncates them.
        // A reset in 错题复习 (wrong_reset_at) counts too: otherwise the grade would be
        // saved after it and come back the next time 错题复习 opens.
        if ((p.practice_reset_at?.toISOString() ?? null) !== resetAt || active.newer_reset || active.newer_wrong_reset || active.newer_answer) throw fail('这道题已重新作答或重置，本次评分未计入，请重新提交');
        const correct = grading.score >= grading.threshold,
          progress = nextProgress(p, correct, req.user.settings.removeAfter);
        const result = {
          revision: q.revision,
          correct,
          answer: null,
          explanation: current.body.explanation,
          referenceImages: current.body.referenceImages || [],
          selfAssessed: false,
          gradingMethod: 'ai',
          aiGrading: grading,
          submittedImages: data.answerImages,
          ...progress,
          removed: p.wrong && !progress.wrong
        };
        await c.query('UPDATE progress SET wrong=$1,streak=$2,last_correct=$3,last_answered_at=clock_timestamp() WHERE user_id=$4 AND question_id=$5', [progress.wrong, progress.streak, correct, user, q.id]);
        await c.query('INSERT INTO attempts(id,user_id,question_id,answer,correct,result) VALUES($1,$2,$3,$4,$5,$6)', [data.attemptId, user, q.id, JSON.stringify(data.answer), correct, result]);
        return result;
      });
      res.json(result);
    } finally {
      await pool.query('DELETE FROM ai_grading_jobs WHERE attempt_id=$1 AND token=$2', [data.attemptId, token]);
    }
  });
}
