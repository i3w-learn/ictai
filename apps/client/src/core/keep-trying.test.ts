import { describe, expect, it } from 'vitest';
import { ApiCallError } from './api-client';
import { keepTrying } from './keep-trying';

const cutOff = () => new ApiCallError(0, 'SERVER_UNREACHABLE', 'Cannot reach the school server.');

// Fails with `errors` in turn, then answers 'ok'.
function sender(errors: Error[]) {
  let calls = 0;
  const send = async () => {
    const e = errors[calls++];
    if (e) throw e;
    return 'ok';
  };
  return { send, calls: () => calls };
}

describe('keepTrying', () => {
  it('gets the answer through once the network is back', async () => {
    const s = sender([cutOff(), cutOff()]);
    await expect(keepTrying(s.send, { waitMs: 0 })).resolves.toBe('ok');
    expect(s.calls()).toBe(3);
  });

  it('gives up after a few tries and says why', async () => {
    const s = sender([cutOff(), cutOff(), cutOff(), cutOff(), cutOff()]);
    await expect(keepTrying(s.send, { waitMs: 0 })).rejects.toMatchObject({ code: 'SERVER_UNREACHABLE' });
    expect(s.calls()).toBe(4);
  });

  it('stops at once when the server answers, even with a no', async () => {
    const s = sender([new ApiCallError(409, 'TIME_UP', 'Time ran out for this question.')]);
    await expect(keepTrying(s.send, { waitMs: 0 })).rejects.toMatchObject({ status: 409 });
    expect(s.calls()).toBe(1);
  });
});
