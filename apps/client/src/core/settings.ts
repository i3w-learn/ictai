import { z } from 'zod';
import type { Platform } from '../platform/platform';

// What a device remembers between restarts. Spec 2.5: the server's ID, not its IP.
export const ServerTarget = z.object({
  serverId: z.string(),
  name: z.string(),
  certFp: z.string(),
  addr: z.string(),
  port: z.number(),
});
export type ServerTarget = z.infer<typeof ServerTarget>;

export const DeviceSettings = z.object({
  role: z.enum(['console', 'student', 'board']).nullable(),
  server: ServerTarget.nullable(),
  device: z.object({ deviceId: z.string(), token: z.string(), name: z.string() }).nullable(),
});
export type DeviceSettings = z.infer<typeof DeviceSettings>;

export const EMPTY_SETTINGS: DeviceSettings = { role: null, server: null, device: null };

export const baseUrl = (t: Pick<ServerTarget, 'addr' | 'port'>) => `https://${t.addr}:${t.port}`;

export class SettingsStore {
  constructor(private readonly platform: Platform, private readonly retryMs = 1000) {}

  // Never fails: a PC that cannot read its settings would stay on "Starting..." with no button to
  // get out. A file held for a moment (Windows Defender, the indexer) gets a second try; after
  // that the PC starts as new and joins the lab again.
  async load(): Promise<DeviceSettings> {
    let raw: unknown;
    try {
      raw = await this.platform.loadSettings();
    } catch {
      await new Promise((r) => setTimeout(r, this.retryMs));
      raw = await this.platform.loadSettings().catch(() => null);
    }
    const parsed = DeviceSettings.safeParse(raw);
    return parsed.success ? parsed.data : EMPTY_SETTINGS;
  }

  save(s: DeviceSettings): Promise<void> {
    return this.platform.saveSettings(s);
  }

  clear(): Promise<void> {
    return this.platform.clearSettings();
  }
}

// The newest copy of a value, for code that lives outside React and must never work with an old one.
export class Current<T> {
  constructor(private value: T) {}
  get = () => this.value;
  set = (value: T) => { this.value = value; };
}
