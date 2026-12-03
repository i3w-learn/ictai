import type { AiLanguage, AiQuizRequest, AiQuizResult, Question } from '@ict/contracts';
import { z, ZodError } from 'zod';
import { AppError, notFound } from '../../core/errors.js';
import type { Llm } from './llm-client.js';
import { ANSWER_SYSTEM, answerPrompt, THINKING_ROOM, WRITE_SYSTEM, writeQuizPrompt } from './prompts.js';

type Raw = { text: string; options: string[]; correct: number };

const Written = z.object({
  questions: z.array(z.object({
    text: z.string(),
    options: z.array(z.string()).min(4).max(4),
    correct: z.number().int().min(0).max(3),
  })),
});

const DEVANAGARI = /[ऀ-ॿ]/;
const ENGLISH_WORD = /[A-Za-z]{5,}/;
const EXTRA_ROUNDS = 2;

// Small models write maths as LaTeX ($\frac{1}{2}$) or wrap numbers in odd marks (†3/4‡).
// Students see plain text, so turn those into 1/2 and 3/4.
export function cleanText(s: string): string {
  return s
    .replace(/(\d)\s*\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1 $2/$3')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
    .replace(/[$†‡]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([?.,!:;])/g, '$1')
    .trim();
}

// Code checks on one question. Returns why it fails, or null when it passes.
export function checkQuestion(q: Raw, language: AiLanguage): string | null {
  const options = q.options.map((o) => o.trim());
  if (options.length !== 4) return 'needs exactly 4 options';
  if (options.some((o) => !o)) return 'has an empty option';
  if (new Set(options.map((o) => o.toLowerCase())).size !== 4) return 'has two options the same';
  if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3) return 'has no valid right answer';
  if (!q.text.trim() || q.text.length > 500 || options.some((o) => o.length > 200)) return 'is empty or too long';
  const all = [q.text, ...options];
  if (language === 'en' && all.some((s) => DEVANAGARI.test(s))) return 'is not in English';
  if (language === 'hi') {
    if (!DEVANAGARI.test(q.text)) return 'is not in Hindi';
    // Numbers, units and short terms (25, 5 cm, CO2, DNA) are fine in Hindi; English words are not.
    if (options.some((o) => !DEVANAGARI.test(o) && ENGLISH_WORD.test(o))) return 'has an option not in Hindi';
  }
  return null;
}

// Question i is shown with its options rotated, so the right answer moves before the model is asked again.
const shiftOf = (i: number) => (i % 3) + 1;

// Small models tend to put the right answer in the same place every time, so students could guess it.
// This puts the four options in a random order and keeps track of where the right one went.
export function shuffleOptions(q: Raw, random: () => number = Math.random): Raw {
  const order = [0, 1, 2, 3];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return { text: q.text, options: order.map((from) => q.options[from]!), correct: order.indexOf(q.correct) };
}

// Spec 9 /ai/quiz: write → check in code → ask the model again to answer each question blind.
// A question that fails either check is thrown away, and the next round writes new ones in its place,
// so the teacher only gets questions the model answered the same way twice.
// The options of each kept question are shuffled last, after all the checks.
export class QuizGenerator {
  constructor(
    private readonly llm: Llm,
    private readonly className: (classId: string) => string | null,
    private readonly random: () => number = Math.random,
  ) {}

  async generate(req: AiQuizRequest, signal: AbortSignal): Promise<AiQuizResult> {
    const className = this.className(req.classId);
    if (!className) throw notFound('Class');

    const kept: Raw[] = [];
    // Every question that reached the second check, kept or not, so a thrown-away one is not written again.
    const tried: string[] = [];
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    for (let round = 0; round <= EXTRA_ROUNDS && kept.length < req.count; round++) {
      signal.throwIfAborted();
      const fresh: Raw[] = [];
      for (const raw of await this.write(req, className, req.count - kept.length, tried, signal)) {
        const q = { text: cleanText(raw.text), options: raw.options.map(cleanText), correct: raw.correct };
        const seen = tried.some((t) => same(t, q.text));
        if (!seen && !checkQuestion(q, req.language) && kept.length + fresh.length < req.count) {
          fresh.push(q);
          tried.push(q.text);
        }
      }
      if (!fresh.length) continue;
      signal.throwIfAborted();
      const agreed = await this.askAgain(fresh, signal);
      kept.push(...fresh.filter((_, i) => agreed[i]));
    }
    if (!kept.length) {
      throw new AppError(422, 'AI_NO_QUESTIONS', 'The AI could not write questions that passed the checks. Try a different topic.');
    }
    return {
      questions: kept.map((q): Question => ({ ...shuffleOptions(q, this.random), marks: 1 })),
      note: kept.length < req.count ? `Only ${kept.length} of ${req.count} questions passed the checks.` : null,
    };
  }

  // A reply that breaks the shape counts as a round with no good questions.
  private async write(req: AiQuizRequest, className: string, count: number, avoid: string[], signal: AbortSignal): Promise<Raw[]> {
    try {
      const out = await this.llm.json({
        system: WRITE_SYSTEM,
        user: writeQuizPrompt({ className, subject: req.subject, topic: req.topic, count, language: req.language, avoid }),
        schema: Written,
        maxTokens: 300 * count + THINKING_ROOM,
        signal,
      });
      return out.questions;
    } catch (err) {
      if (err instanceof ZodError || err instanceof SyntaxError) return [];
      throw err;
    }
  }

  // All questions in one request (faster than one each); options rotated so position gives nothing away.
  // Answers, per question, whether the model picked the marked option again. A reply that breaks the shape agrees with none.
  private async askAgain(questions: Raw[], signal: AbortSignal): Promise<boolean[]> {
    const shown = questions.map((q, i) => ({ text: q.text, options: q.options.map((_, p) => q.options[(p + shiftOf(i)) % 4]!) }));
    const Answers = z.object({ answers: z.array(z.number().int().min(-1).max(3)).length(questions.length) });
    let answers: number[];
    try {
      answers = (await this.llm.json({ system: ANSWER_SYSTEM, user: answerPrompt(shown), schema: Answers, maxTokens: 20 * questions.length + THINKING_ROOM, signal })).answers;
    } catch (err) {
      if (!(err instanceof ZodError || err instanceof SyntaxError)) throw err;
      answers = [];
    }
    return questions.map((q, i) => {
      const pick = answers[i] ?? -1;
      return pick >= 0 && (pick + shiftOf(i)) % 4 === q.correct;
    });
  }
}
