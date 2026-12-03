import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AiQuizRequest } from '@ict/contracts';
import type { Llm, LlmRequest } from '../src/modules/ai/llm-client.js';
import { checkQuestion, cleanText, QuizGenerator, shuffleOptions } from '../src/modules/ai/quiz-generator.js';

type Raw = { text: string; options: string[]; correct: number };

// A model whose replies are scripted in order; it records every request.
function scripted(replies: unknown[]) {
  const requests: LlmRequest<unknown>[] = [];
  const llm: Llm = {
    async json<T>(req: LlmRequest<T>) {
      requests.push(req as LlmRequest<unknown>);
      if (!replies.length) throw new Error('no reply scripted');
      return replies.shift() as T;
    },
  };
  return { llm, requests };
}

const classId = randomUUID();
const req = (over: Partial<AiQuizRequest> = {}): AiQuizRequest =>
  ({ classId, subject: 'Maths', topic: 'Fractions', count: 3, language: 'en', ...over });
// A random number just under 1 makes the shuffle keep the order, so these tests see the options as written.
const gen = (llm: Llm, random = () => 0.999) => new QuizGenerator(llm, (id) => (id === classId ? '7' : null), random);
const signal = () => new AbortController().signal;

const q = (n: number, correct = 1): Raw => ({ text: `Question ${n}?`, options: [`a${n}`, `b${n}`, `c${n}`, `d${n}`], correct });

// The generator shows option k of question i at position (k - shift + 4) % 4 with shift = (i % 3) + 1,
// so the model answering "the right one" picks (correct - shift + 4) % 4.
const rightPick = (i: number, correct: number) => (correct - ((i % 3) + 1) + 4) % 4;

describe('checkQuestion', () => {
  it('accepts a good question', () => expect(checkQuestion(q(1), 'en')).toBeNull());
  it('needs 4 options', () => expect(checkQuestion({ ...q(1), options: ['a', 'b', 'c'] }, 'en')).not.toBeNull());
  it('needs different options', () => expect(checkQuestion({ ...q(1), options: ['a', 'A ', 'c', 'd'] }, 'en')).not.toBeNull());
  it('needs no empty option', () => expect(checkQuestion({ ...q(1), options: ['a', ' ', 'c', 'd'] }, 'en')).not.toBeNull());
  it('needs a valid answer', () => expect(checkQuestion({ ...q(1), correct: 5 }, 'en')).not.toBeNull());
  it('English has no Hindi script', () => expect(checkQuestion({ ...q(1), text: 'आधा क्या है?' }, 'en')).not.toBeNull());
  it('Hindi allows units and short terms like cm, CO2, DNA', () => {
    expect(checkQuestion({ text: 'इस रेखा की लंबाई क्या है?', options: ['5 cm', '10 cm', 'CO2', 'DNA'], correct: 0 }, 'hi')).toBeNull();
  });
  it('Hindi drops options that are English words', () => {
    expect(checkQuestion({ text: 'पौधे कौन सी गैस छोड़ते हैं?', options: ['Oxygen', 'नाइट्रोजन', 'मीथेन', 'हीलियम'], correct: 0 }, 'hi')).not.toBeNull();
  });
  it('Hindi needs Devanagari', () => {
    expect(checkQuestion(q(1), 'hi')).not.toBeNull();
    expect(checkQuestion({ text: '4 का आधा क्या है?', options: ['1', '2', '3', 'चार'], correct: 1 }, 'hi')).toBeNull();
  });
});

describe('cleanText', () => {
  it('turns LaTeX fractions into plain ones', () => expect(cleanText('Half is $\\frac{1}{2}$ and $1\\frac{1}{2}$')).toBe('Half is 1/2 and 1 1/2'));
  it('removes stray marker symbols', () => expect(cleanText('†3/4‡ of a †5†metre rope')).toBe('3/4 of a 5 metre rope'));
  it('leaves Hindi alone', () => expect(cleanText('4 का आधा क्या है?')).toBe('4 का आधा क्या है?'));
});

describe('QuizGenerator', () => {
  it('cleans the text of what it keeps', async () => {
    const odd: Raw = { text: 'Which is $\\frac{1}{2}$?', options: ['†1/2‡', '1/3', '1/4', '1/5'], correct: 0 };
    const { llm } = scripted([{ questions: [odd] }, { answers: [rightPick(0, 0)] }]);
    const out = await gen(llm).generate(req({ count: 1 }), signal());
    expect(out.questions[0]).toMatchObject({ text: 'Which is 1/2?', options: ['1/2', '1/3', '1/4', '1/5'] });
  });

  it('returns the questions that pass the second check', async () => {
    const { llm } = scripted([
      { questions: [q(0), q(1), q(2)] },
      { answers: [rightPick(0, 1), rightPick(1, 1), rightPick(2, 1)] },
    ]);
    const out = await gen(llm).generate(req(), signal());
    expect(out.questions).toHaveLength(3);
    expect(out.questions[0]).toEqual({ ...q(0), marks: 1 });
    expect(out).not.toHaveProperty('flags');
    expect(out.note).toBeNull();
  });

  it('throws away a question when the second answer differs, and writes new ones in its place', async () => {
    const { llm, requests } = scripted([
      { questions: [q(0), q(1), q(2)] },
      { answers: [rightPick(0, 1), (rightPick(1, 1) + 1) % 4, -1] },
      { questions: [q(3), q(4)] },
      { answers: [rightPick(0, 1), rightPick(1, 1)] },
    ]);
    const out = await gen(llm).generate(req(), signal());
    expect(out.questions.map((x) => x.text)).toEqual(['Question 0?', 'Question 3?', 'Question 4?']);
    expect(out.note).toBeNull();
    // The second writing round asks for 2 and is told not to repeat any earlier question, kept or thrown away.
    expect(requests[2]!.user).toContain('Write 2 ');
    for (const text of ['Question 0?', 'Question 1?', 'Question 2?']) expect(requests[2]!.user).toContain(`- ${text}`);
  });

  it('does not take back a thrown-away question when the model writes it again', async () => {
    const { llm } = scripted([
      { questions: [q(0), q(1)] },
      { answers: [rightPick(0, 1), -1] },
      { questions: [q(1)] },
      { questions: [] },
    ]);
    const out = await gen(llm).generate(req({ count: 2 }), signal());
    expect(out.questions.map((x) => x.text)).toEqual(['Question 0?']);
    expect(out.note).toBe('Only 1 of 2 questions passed the checks.');
  });

  it('gives up when no question passes the second check in any round', async () => {
    const { llm, requests } = scripted([
      { questions: [q(0)] }, { answers: [-1] },
      { questions: [q(1)] }, { answers: [-1] },
      { questions: [q(2)] }, { answers: [-1] },
    ]);
    await expect(gen(llm).generate(req({ count: 1 }), signal())).rejects.toMatchObject({ code: 'AI_NO_QUESTIONS' });
    expect(requests).toHaveLength(6);
  });

  it('a second-check reply with the wrong number of answers agrees with none', async () => {
    const llm: Llm = {
      async json<T>(r: LlmRequest<T>) {
        // The real client checks the reply against the schema, so do the same here.
        const reply = r.user.includes('Write') ? { questions: [q(0), q(1)] } : { answers: [1] };
        return r.schema.parse(reply);
      },
    };
    await expect(gen(llm).generate(req({ count: 2 }), signal())).rejects.toMatchObject({ code: 'AI_NO_QUESTIONS' });
  });

  it('ask-again does not reveal the answer and shuffles the options', async () => {
    const { llm, requests } = scripted([{ questions: [q(0)] }, { answers: [rightPick(0, 1)] }]);
    await gen(llm).generate(req({ count: 1 }), signal());
    const ask = requests[1]!.user;
    expect(ask).not.toMatch(/correct|answer is/i);
    // shift 1 for question 0: shown order is b0, c0, d0, a0
    expect(ask.indexOf('b0')).toBeLessThan(ask.indexOf('a0'));
  });

  it('drops bad questions', async () => {
    const bad: Raw[] = [{ ...q(0), options: ['x', 'x', 'y', 'z'] }, { ...q(1), correct: 5 }, q(2)];
    const { llm } = scripted([{ questions: bad }, { answers: [rightPick(0, 1)] }, { questions: [] }, { questions: [] }]);
    const out = await gen(llm).generate(req(), signal());
    expect(out.questions.map((x) => x.text)).toEqual(['Question 2?']);
  });

  it('drops questions in the wrong language', async () => {
    const hindi: Raw = { text: '4 का आधा क्या है?', options: ['एक', 'दो', 'तीन', 'चार'], correct: 1 };
    const { llm } = scripted([{ questions: [hindi, q(1)] }, { answers: [rightPick(0, 1)] }, { questions: [] }, { questions: [] }]);
    const out = await gen(llm).generate(req({ language: 'hi', count: 2 }), signal());
    expect(out.questions.map((x) => x.text)).toEqual([hindi.text]);
  });

  it('drops a repeated question', async () => {
    const { llm } = scripted([{ questions: [q(0), q(0)] }, { answers: [rightPick(0, 1)] }, { questions: [] }, { questions: [] }]);
    const out = await gen(llm).generate(req({ count: 2 }), signal());
    expect(out.questions).toHaveLength(1);
  });

  it('tops up dropped questions', async () => {
    const { llm, requests } = scripted([
      { questions: [q(0), { ...q(9), correct: 7 }, { ...q(8), correct: 7 }] },
      { answers: [rightPick(0, 1)] },
      { questions: [q(1), q(2)] },
      { answers: [rightPick(0, 1), rightPick(1, 1)] },
    ]);
    const out = await gen(llm).generate(req(), signal());
    expect(out.questions).toHaveLength(3);
    expect(requests[2]!.user).toContain('Write 2 ');
  });

  it('stops after 2 extra rounds and says how many passed', async () => {
    const { llm, requests } = scripted([
      { questions: [q(0)] }, { answers: [rightPick(0, 1)] },
      { questions: [] }, { questions: [] },
    ]);
    const out = await gen(llm).generate(req(), signal());
    expect(out.note).toBe('Only 1 of 3 questions passed the checks.');
    expect(requests.filter((r) => r.user.includes('Write'))).toHaveLength(3);
  });

  it('refuses an unknown class', async () => {
    const { llm } = scripted([]);
    await expect(gen(llm).generate(req({ classId: randomUUID() }), signal())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('stops when the job is cancelled', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const { llm } = scripted([{ questions: [q(0)] }]);
    await expect(gen(llm).generate(req(), ctl.signal)).rejects.toThrow();
  });
});

describe('shuffleOptions', () => {
  it('keeps the same four options and still points at the right one', () => {
    for (let run = 0; run < 200; run++) {
      const before = q(run, run % 4);
      const after = shuffleOptions(before);
      expect([...after.options].sort()).toEqual([...before.options].sort());
      expect(after.options[after.correct]).toBe(before.options[before.correct]);
    }
  });

  it('moves the right answer to every position over many runs', () => {
    const seen = new Set<number>();
    for (let run = 0; run < 200; run++) seen.add(shuffleOptions(q(0, 1)).correct);
    expect([...seen].sort()).toEqual([0, 1, 2, 3]);
  });

  it('the quiz maker hands out shuffled options', async () => {
    // A random number of 0 always swaps with the first place: a b c d becomes b c d a.
    const { llm } = scripted([{ questions: [q(0, 0)] }, { answers: [rightPick(0, 0)] }]);
    const out = await gen(llm, () => 0).generate(req({ count: 1 }), signal());
    expect(out.questions[0]).toMatchObject({ options: ['b0', 'c0', 'd0', 'a0'], correct: 3 });
  });
});
