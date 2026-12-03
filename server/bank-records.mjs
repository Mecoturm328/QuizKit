// Answer records carried in an exported bank file (server only: hashing).
//
// Export puts, on every question the user has touched, a `records` object:
// the question's fingerprint and revision at export time, its progress row and
// every attempt (oldest first), sealed with an HMAC over the account and the
// records. Importing the file creates a new bank with new question ids; sealed
// records are copied onto the new questions, so the old bank and its history
// stay exactly as they were. Records that fail the seal — another account's, or
// edited by hand — are dropped and the questions imported alone.
//
// A question edited in the file in a way that changes grading (assessment():
// type, stem, options, answer, and for subjective questions the reference
// answer) no longer matches its fingerprint. Its attempts are kept as history of
// an older version and its mastery starts over — the same rule as editing a
// question in place (question-management.mjs).
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { assessment, isSubjective, recordsBodySchema, questionRecordsSchema, MAX_IMPORTED_ATTEMPTS, MAX_ATTEMPTS_PER_QUESTION } from './questions.mjs';
import { answerImageSchema, storedGradingSchema } from './grading-rubric.mjs';
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  return JSON.stringify(value ?? null);
}
// Key order differs between a body read back from jsonb and one parsed from a
// file, so the hash is taken over a key-sorted serialization.
export function assessmentFingerprint(body) {
  return createHash('sha256').update(stable(assessment(body))).digest('hex');
}
// Sealed over the records as the schema normalizes them, so the value computed
// at export matches the one recomputed from the parsed file.
export function recordsSeal(key, userId, records) {
  const {
    seal,
    ...body
  } = records;
  return createHmac('sha256', key).update(userId + '\n' + stable(recordsBodySchema.parse(body))).digest('hex');
}
function sealMatches(key, userId, records) {
  let expected;
  try {
    expected = Buffer.from(recordsSeal(key, userId, records), 'hex');
  } catch {
    return false;
  }
  const given = Buffer.from(records.seal || '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
// Keep only the records this server sealed for this account, checked one
// question at a time: a damaged, edited or foreign record costs that question
// its records, never the import. Also holds the whole file to
// MAX_IMPORTED_ATTEMPTS. Returns the bank (records parsed) and how many
// questions lost their records.
export function ownRecordsOnly(bank, userId, key) {
  let skipped = 0,
    budget = MAX_IMPORTED_ATTEMPTS;
  const questions = bank.questions.map(q => {
    if (q.records == null) return q;
    const {
      records,
      ...rest
    } = q;
    const parsed = questionRecordsSchema.safeParse(records);
    if (parsed.success && parsed.data.attempts.length <= budget && sealMatches(key, userId, parsed.data)) {
      budget -= parsed.data.attempts.length;
      return {
        ...rest,
        records: parsed.data
      };
    }
    skipped++;
    return rest;
  });
  return {
    bank: {
      ...bank,
      questions
    },
    skipped
  };
}

// What of a stored result belongs to the attempt itself. The answer key,
// explanation and reference images come from the question and are rebuilt
// from the imported question, so they are neither exported (every attempt
// would carry its own copy of the reference images) nor trusted from a file.
const ATTEMPT_FIELDS = ['revision', 'correct', 'selfAssessed', 'gradingMethod', 'aiGrading', 'submittedImages'];
const attemptResult = (result, images) => Object.fromEntries(ATTEMPT_FIELDS.filter(k => result?.[k] !== undefined && (images || k !== 'submittedImages')).map(k => [k, result[k]]));

// rows: the bank's questions; progress: progress rows by question id; attempts:
// attempt rows by question id, oldest first. Timestamps are ISO strings with
// microseconds (Date would truncate them; see practice_reset_at below).
//
// The file has to import again, so it is held to the import's limits: at most
// MAX_ATTEMPTS_PER_QUESTION per question and MAX_IMPORTED_ATTEMPTS in all,
// keeping each question's newest attempts (trimmed counts the rest). images:
// false leaves drawing-answer photos out, for a file that would otherwise be
// too large to upload (the route decides).
export function exportQuestions(rows, {
  progress = new Map(),
  attempts = new Map(),
  userId,
  key,
  images = true
} = {}) {
  let omitted = 0,
    trimmed = 0,
    budget = MAX_IMPORTED_ATTEMPTS;
  const questions = rows.map(row => {
    const p = progress.get(row.id),
      all = attempts.get(row.id) || [];
    if (!p && !all.length) return row.body;
    const keep = Math.min(all.length, MAX_ATTEMPTS_PER_QUESTION, budget),
      list = all.slice(all.length - keep);
    const records = {
      fingerprint: assessmentFingerprint(row.body),
      revision: row.revision ?? 1,
      progress: p ? {
        wrong: p.wrong,
        streak: p.streak,
        bookmarked: p.bookmarked,
        lastCorrect: p.last_correct,
        lastAnsweredAt: p.last_answered_at,
        practiceResetAt: p.practice_reset_at
      } : null,
      attempts: list.map(a => ({
        // The first attempt this one was copied from, so the same answer
        // imported into several banks still counts once in the statistics.
        origin: a.origin_id ?? a.id,
        answer: a.answer,
        correct: a.correct,
        result: attemptResult(a.result, images),
        createdAt: a.created_at
      }))
    };
    // Data the import would refuse anyway (from an older version, say) leaves
    // that question's records out rather than failing the whole export.
    if (!recordsBodySchema.safeParse(records).success) {
      omitted++;
      return row.body;
    }
    budget -= keep;
    trimmed += all.length - keep;
    return {
      ...row.body,
      records: {
        ...records,
        seal: recordsSeal(key, userId, records)
      }
    };
  });
  return {
    questions,
    omitted,
    trimmed
  };
}

// The result stored for a restored attempt: what belongs to the attempt, checked
// again, plus the answer key and explanation of the question as imported — the
// same fields POST /api/answers and AI grading write.
function restoredResult(body, a, revision) {
  const r = a.result;
  const base = {
    revision,
    correct: a.correct,
    answer: isSubjective(body.type) ? null : body.answer,
    explanation: body.explanation,
    referenceImages: body.referenceImages || []
  };
  if (!isSubjective(body.type)) return base;
  const grading = r.gradingMethod === 'ai' ? storedGradingSchema.safeParse(r.aiGrading) : null;
  const images = z.array(answerImageSchema).max(4).safeParse(r.submittedImages ?? []);
  return {
    ...base,
    selfAssessed: !grading?.success,
    gradingMethod: grading?.success ? 'ai' : 'self',
    ...(grading?.success ? {
      aiGrading: grading.data
    } : {}),
    submittedImages: images.success ? images.data : []
  };
}
// What to write for one imported question (new revision is always 1).
export function restorePlan(body, records) {
  const changed = assessmentFingerprint(body) !== records.fingerprint;
  const p = records.progress;
  return {
    changed,
    progress: p ? {
      wrong: p.wrong,
      bookmarked: p.bookmarked,
      practiceResetAt: p.practiceResetAt,
      // Mastery refers to the question as it was answered.
      streak: changed ? 0 : p.streak,
      lastCorrect: changed ? null : p.lastCorrect,
      lastAnsweredAt: changed ? null : p.lastAnsweredAt
    } : null,
    attempts: records.attempts.map(a => {
      // An attempt counts for the new question only if it answered the very
      // version that was exported and that version was not edited since.
      // Revision 0 never matches a question, so the rest stay history only.
      const current = !changed && Number(a.result.revision ?? 1) === records.revision;
      return {
        origin: a.origin ?? null,
        answer: a.answer,
        correct: a.correct,
        createdAt: a.createdAt,
        result: restoredResult(body, a, current ? 1 : 0)
      };
    })
  };
}

// c: a transaction client. Returns how many attempts were written.
export async function restoreRecords(c, userId, questionId, body, records) {
  const plan = restorePlan(body, records);
  if (plan.progress) {
    const p = plan.progress;
    await c.query(`INSERT INTO progress(user_id,question_id,wrong,streak,bookmarked,last_correct,last_answered_at,practice_reset_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [userId, questionId, p.wrong, p.streak, p.bookmarked, p.lastCorrect, p.lastAnsweredAt, p.practiceResetAt]);
  }
  // One statement per question: a bank can bring tens of thousands of attempts.
  if (plan.attempts.length) await c.query(`INSERT INTO attempts(id,user_id,question_id,answer,correct,result,created_at,origin_id)
    SELECT id, $1, $2, answer, correct, result, created_at, origin_id
      FROM unnest($3::uuid[], $4::jsonb[], $5::boolean[], $6::jsonb[], $7::timestamptz[], $8::uuid[])
        AS t(id, answer, correct, result, created_at, origin_id)`, [userId, questionId, plan.attempts.map(() => randomUUID()), plan.attempts.map(a => JSON.stringify(a.answer)), plan.attempts.map(a => a.correct), plan.attempts.map(a => JSON.stringify(a.result)), plan.attempts.map(a => a.createdAt), plan.attempts.map(a => a.origin)]);
  return {
    attempts: plan.attempts.length,
    changed: plan.changed
  };
}
