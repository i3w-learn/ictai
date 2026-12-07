import { createSign } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Clock } from '../core/clock.js';
import type { EventLog } from '../core/event-log.js';

// Sends the server's log files to our Google Cloud bucket, so we can see what went wrong in a school
// without going there. The lab has no internet most days: then this does nothing and tries again
// later. Nothing in the app waits for it or needs it.
//
// The log files only ever grow, so we remember how far into each file we have sent and send only the
// new part, as a new file in the bucket each time. The key we hold may add files to the bucket; it
// cannot read, change or delete them.

export interface UploadKey {
  clientEmail: string;
  privateKey: string;
}

// The key is the service account's JSON file, as text or as base64 of that text.
export function parseUploadKey(text: string | undefined): UploadKey | null {
  const raw = text?.trim();
  if (!raw) return null;
  try {
    const json = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as Record<string, unknown>;
    if (typeof json.client_email !== 'string' || typeof json.private_key !== 'string') return null;
    return { clientEmail: json.client_email, privateKey: json.private_key };
  } catch {
    return null;
  }
}

// "Sunrise Public School, Pune" + the server's ID -> "sunrise-public-school-pune_3f9a1c2e-...".
// The ID keeps two schools with the same name apart.
export function schoolFolder(name: string, serverId: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'school'}_${serverId}`;
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
const MAX_PIECE = 4 * 1024 * 1024;
const MAX_PER_ROUND = 16 * 1024 * 1024;
const WAIT_MS = 30_000;

// Google said no (a wrong or removed key, a wrong bucket). Different from "no internet".
class Refused extends Error {}

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

function signedRequest(key: UploadKey, atMs: number): string {
  const iat = Math.floor(atMs / 1000);
  const body = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iss: key.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }))}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(key.privateKey).toString('base64url')}`;
}

async function accessToken(key: UploadKey, fetchFn: typeof fetch, atMs: number, secondTry = false): Promise<string> {
  const res = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedRequest(key, atMs) }).toString(),
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (res.ok) return ((await res.json()) as { access_token: string }).access_token;
  // A school PC that is never online often has the wrong date, and Google refuses a request stamped
  // with a wrong time. Google's answer carries the right time, so we ask once more using that.
  const theirs = Date.parse(res.headers.get('date') ?? '');
  if (!secondTry && Number.isFinite(theirs) && Math.abs(theirs - atMs) > 5 * 60_000) return accessToken(key, fetchFn, theirs, true);
  throw new Refused(`sign-in ${res.status}`);
}

interface State {
  offsets: Record<string, number>;
  lastSentAt: number | null;
}

export interface LogUploaderOptions {
  // The log files to send. A file that is not there (yet) is skipped.
  files: string[];
  // Where we remember how far into each file we have sent.
  stateFile: string;
  bucket: string;
  key: UploadKey;
  folder: () => string;
  now: Clock;
  log: EventLog;
  fetch?: typeof fetch;
}

const size = (file: string) => (existsSync(file) ? statSync(file).size : -1);

export function createLogUploader(o: LogUploaderOptions) {
  const fetchFn = o.fetch ?? fetch;
  let busy = false;
  let refusedSaid = false;

  const load = (): State => {
    try {
      const s = JSON.parse(readFileSync(o.stateFile, 'utf8')) as Partial<State>;
      return { offsets: s.offsets ?? {}, lastSentAt: s.lastSentAt ?? null };
    } catch {
      return { offsets: {}, lastSentAt: null };
    }
  };
  const save = (s: State) => {
    writeFileSync(`${o.stateFile}.tmp`, JSON.stringify(s));
    renameSync(`${o.stateFile}.tmp`, o.stateFile);
  };

  // The bytes of `file` from `from`, at most one piece. A piece that is not the end of the file stops
  // at the end of a line, so no line is cut in two across files in the bucket.
  const piece = (file: string, from: number, to: number): Buffer => {
    const buf = Buffer.alloc(Math.min(to - from, MAX_PIECE));
    const fd = openSync(file, 'r');
    try {
      const got = readSync(fd, buf, 0, buf.length, from);
      const bytes = buf.subarray(0, got);
      if (from + got >= to) return bytes;
      const lineEnd = bytes.lastIndexOf(10);
      return lineEnd > 0 ? bytes.subarray(0, lineEnd + 1) : bytes;
    } finally {
      closeSync(fd);
    }
  };

  const put = async (token: string, name: string, bytes: Buffer) => {
    // "Only if there is no such file yet": sending the same piece twice (the first answer was lost
    // when the internet dropped) is answered 412, which means it is already there.
    const url = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(o.bucket)}/o?uploadType=media&ifGenerationMatch=0&name=${encodeURIComponent(name)}`;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain; charset=utf-8' },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(WAIT_MS * 4),
    });
    if (!res.ok && res.status !== 412) throw new Refused(`upload ${res.status}`);
  };

  // One round: send what is new in every file. Gives back how many bytes went.
  async function round(): Promise<number> {
    const state = load();
    let token: string | null = null;
    let sent = 0;

    // Sends `file` from `from` to `to`; gives back how far it got (less than `to` when the round is full).
    const send = async (file: string, name: string, from: number, to: number): Promise<number> => {
      while (from < to && sent < MAX_PER_ROUND) {
        const bytes = piece(file, from, to);
        if (!bytes.length) break;
        token ??= await accessToken(o.key, fetchFn, o.now());
        const stamp = new Date(o.now()).toISOString().replace(/[:.]/g, '-');
        // The place in the file is in the name, so the same piece always gets the same name.
        await put(token, `${o.folder()}/${name}/${stamp.slice(0, 10)}/${String(from).padStart(10, '0')}-${stamp}.log`, bytes);
        from += bytes.length;
        sent += bytes.length;
        state.offsets[name] = from;
        state.lastSentAt = o.now();
        save(state);
      }
      return from;
    };

    for (const file of o.files) {
      const name = basename(file);
      const now = size(file);
      if (now < 0) continue;
      let from = state.offsets[name] ?? 0;
      if (now < from) {
        // The file is shorter than what we sent: it was put aside and started afresh. Send the
        // unsent end of the old one (kept as "<file>.1") first, then start the new one from the top.
        const old = size(`${file}.1`);
        if (old > from && (await send(`${file}.1`, name, from, old)) < old) continue;
        from = 0;
        state.offsets[name] = 0;
        save(state);
      }
      if (now > from) await send(file, name, from, now);
    }
    return sent;
  }

  // Never throws: no internet is the usual day, and a lesson must never notice this.
  async function tick(): Promise<number> {
    if (busy) return 0;
    busy = true;
    try {
      const sent = await round();
      refusedSaid = false;
      return sent;
    } catch (err) {
      // Said once, not every round. "No internet" is not said at all: it would fill the diary.
      if (err instanceof Refused && !refusedSaid) {
        refusedSaid = true;
        o.log('logs.upload.refused', { why: err.message });
      }
      return 0;
    } finally {
      busy = false;
    }
  }

  return {
    tick,
    lastSentAt: () => load().lastSentAt,
    // The first try is soon after the server starts, then one every `everyMs`.
    start(everyMs: number, firstMs = 2 * 60_000) {
      setTimeout(() => void tick(), firstMs).unref();
      setInterval(() => void tick(), everyMs).unref();
    },
  };
}
