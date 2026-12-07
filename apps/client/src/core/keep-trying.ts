import { ApiCallError } from './api-client';

// Says something again while the server cannot be reached for a moment (a cable knocked out, the
// Server PC's network coming back), instead of making the student press again. Only for calls that
// are safe to say twice. Any answer from the server, even a refusal, ends it.
export async function keepTrying<T>(send: () => Promise<T>, opts: { tries?: number; waitMs?: number } = {}): Promise<T> {
  const { tries = 4, waitMs = 2000 } = opts;
  for (let i = 1; ; i++) {
    try {
      return await send();
    } catch (e) {
      const cutOff = e instanceof ApiCallError && e.code === 'SERVER_UNREACHABLE';
      if (!cutOff || i >= tries) throw e;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
