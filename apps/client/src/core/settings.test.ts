import { describe, expect, it } from 'vitest';
import { PlatformError, type Platform } from '../platform/platform';
import { EMPTY_SETTINGS, SettingsStore } from './settings';

const SAVED = { role: 'student', server: null, device: null };

// Only loadSettings matters here; it answers from `answers` in turn.
function storeWith(answers: Array<unknown | Error>) {
  let reads = 0;
  const platform = {
    loadSettings: async () => {
      const a = answers[Math.min(reads++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    },
  } as unknown as Platform;
  return { store: new SettingsStore(platform, 0), reads: () => reads };
}

describe('loading what this PC remembers', () => {
  it('reads the saved settings', async () => {
    expect(await storeWith([SAVED]).store.load()).toEqual(SAVED);
  });

  it('tries again when the file was held for a moment', async () => {
    const s = storeWith([new PlatformError('storage', 'locked'), SAVED]);
    expect(await s.store.load()).toEqual(SAVED);
    expect(s.reads()).toBe(2);
  });

  it('starts as a new PC, rather than never starting, when the settings cannot be read', async () => {
    const s = storeWith([new PlatformError('storage', 'locked')]);
    expect(await s.store.load()).toEqual(EMPTY_SETTINGS);
    expect(s.reads()).toBe(2);
  });
});
