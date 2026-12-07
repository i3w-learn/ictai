import { createVerify, generateKeyPairSync } from 'node:crypto';
import { appendFileSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogUploader, parseUploadKey, schoolFolder } from '../src/infra/log-upload.js';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const key = { clientEmail: 'uploader@example.iam.gserviceaccount.com', privateKey };
const keyFile = JSON.stringify({ client_email: key.clientEmail, private_key: privateKey });
const NOW = Date.UTC(2026, 11, 7, 9, 30, 0);

interface Sent {
  name: string;
  text: string;
}

// A pretend Google: gives a pass at the sign-in address and keeps what is sent to the bucket.
function google(opts: { online?: () => boolean; tokenStatus?: (assertion: string) => number; uploadStatus?: () => number } = {}) {
  const sent: Sent[] = [];
  const signIns: string[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    if (opts.online && !opts.online()) throw new TypeError('fetch failed');
    const url = new URL(String(input));
    if (url.hostname === 'oauth2.googleapis.com') {
      const assertion = new URLSearchParams(String(init?.body)).get('assertion')!;
      signIns.push(assertion);
      const status = opts.tokenStatus?.(assertion) ?? 200;
      return new Response(JSON.stringify(status === 200 ? { access_token: 'pass-1' } : { error: 'invalid_grant' }), {
        status,
        headers: { date: new Date(NOW).toUTCString() },
      });
    }
    expect(url.pathname).toBe('/upload/storage/v1/b/ictai-logs/o');
    expect(url.searchParams.get('ifGenerationMatch')).toBe('0');
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer pass-1');
    const status = opts.uploadStatus?.() ?? 200;
    if (status === 200) sent.push({ name: url.searchParams.get('name')!, text: Buffer.from(init?.body as Uint8Array).toString('utf8') });
    return new Response('{}', { status });
  }) as typeof fetch;
  return { fetchFn, sent, signIns };
}

function setup(g: ReturnType<typeof google>, now: () => number = () => NOW) {
  const dir = mkdtempSync(join(tmpdir(), 'ict-upload-'));
  const events = join(dir, 'events.log');
  const diary: string[] = [];
  const uploader = createLogUploader({
    files: [events, join(dir, 'startup.log')],
    stateFile: join(dir, 'log-upload.json'),
    bucket: 'ictai-logs',
    key,
    folder: () => 'sunrise_abc',
    now,
    log: (event, d) => diary.push(`${event} ${JSON.stringify(d)}`),
    fetch: g.fetchFn,
  });
  return { dir, events, uploader, diary };
}

const claims = (assertion: string) => JSON.parse(Buffer.from(assertion.split('.')[1]!, 'base64url').toString('utf8'));

describe('sending the logs to our bucket', () => {
  it('reads the key file as text or as base64, and refuses anything else', () => {
    expect(parseUploadKey(keyFile)).toEqual(key);
    expect(parseUploadKey(Buffer.from(keyFile).toString('base64'))).toEqual(key);
    expect(parseUploadKey('')).toBeNull();
    expect(parseUploadKey('not a key')).toBeNull();
    expect(parseUploadKey('{"client_email":"a@b"}')).toBeNull();
  });

  it('is switched off when the server has no key', () => {
    expect(loadConfig({}).logUpload).toBeNull();
    expect(loadConfig({ ICT_LOG_UPLOAD_KEY: keyFile }).logUpload).toEqual({ bucket: 'ictai-logs', key });
  });

  it("names a school's folder from its name and the server's ID", () => {
    expect(schoolFolder('Sunrise Public School, Pune', '3f9a')).toBe('sunrise-public-school-pune_3f9a');
    expect(schoolFolder('सनराइज़ स्कूल', '3f9a')).toBe('school_3f9a');
  });

  it('sends the whole file the first time, then only what is new', async () => {
    const g = google();
    const s = setup(g);
    writeFileSync(s.events, 'one\ntwo\n');
    expect(await s.uploader.tick()).toBe(8);
    expect(g.sent).toEqual([{ name: 'sunrise_abc/events.log/2026-12-07/0000000000-2026-12-07T09-30-00-000Z.log', text: 'one\ntwo\n' }]);

    // Nothing new: nothing is sent, and Google is not even asked for a pass.
    expect(await s.uploader.tick()).toBe(0);
    expect(g.signIns).toHaveLength(1);

    appendFileSync(s.events, 'three\n');
    expect(await s.uploader.tick()).toBe(6);
    expect(g.sent[1]).toEqual({ name: 'sunrise_abc/events.log/2026-12-07/0000000008-2026-12-07T09-30-00-000Z.log', text: 'three\n' });
    expect(s.uploader.lastSentAt()).toBe(NOW);
  });

  it('signs the request for a pass with the key, asking only for the bucket', async () => {
    const g = google();
    const s = setup(g);
    writeFileSync(s.events, 'one\n');
    await s.uploader.tick();
    const [head, body, signature] = g.signIns[0]!.split('.');
    expect(createVerify('RSA-SHA256').update(`${head}.${body}`).verify(pair.publicKey, signature!, 'base64url')).toBe(true);
    expect(claims(g.signIns[0]!)).toMatchObject({ iss: key.clientEmail, aud: 'https://oauth2.googleapis.com/token', iat: NOW / 1000 });
  });

  it('with no internet, says nothing and sends everything when the internet comes', async () => {
    let online = false;
    const g = google({ online: () => online });
    const s = setup(g);
    writeFileSync(s.events, 'one\n');
    expect(await s.uploader.tick()).toBe(0);
    appendFileSync(s.events, 'two\n');
    expect(await s.uploader.tick()).toBe(0);
    expect(s.diary).toEqual([]);

    online = true;
    expect(await s.uploader.tick()).toBe(8);
    expect(g.sent.map((x) => x.text)).toEqual(['one\ntwo\n']);
  });

  it('sends the end of a diary that was put aside, then the new diary from the top', async () => {
    const g = google();
    const s = setup(g);
    writeFileSync(s.events, 'one\n');
    await s.uploader.tick();
    appendFileSync(s.events, 'two\n');
    renameSync(s.events, `${s.events}.1`);
    writeFileSync(s.events, 'n\n');
    await s.uploader.tick();
    expect(g.sent.map((x) => x.text)).toEqual(['one\n', 'two\n', 'n\n']);
    expect(g.sent[2]!.name).toContain('/0000000000-');
  });

  it('sends a big file in pieces that end at the end of a line', async () => {
    const g = google();
    const s = setup(g);
    const line = `${'x'.repeat(1023)}\n`;
    writeFileSync(s.events, line.repeat(5000)); // about 5 MB
    await s.uploader.tick();
    expect(g.sent).toHaveLength(2);
    expect(g.sent.every((x) => x.text.endsWith('\n') && x.text.length % 1024 === 0)).toBe(true);
    expect(g.sent[0]!.text.length + g.sent[1]!.text.length).toBe(5000 * 1024);
  });

  it('takes "already there" as sent, so a piece whose answer was lost is not sent for ever', async () => {
    const g = google({ uploadStatus: () => 412 });
    const s = setup(g);
    writeFileSync(s.events, 'one\n');
    expect(await s.uploader.tick()).toBe(4);
    expect(await s.uploader.tick()).toBe(0);
  });

  it('when Google says no, writes it in the diary once and keeps the lines for later', async () => {
    let status = 403;
    const g = google({ uploadStatus: () => status });
    const s = setup(g);
    writeFileSync(s.events, 'one\n');
    await s.uploader.tick();
    await s.uploader.tick();
    expect(s.diary).toEqual(['logs.upload.refused {"why":"upload 403"}']);
    status = 200;
    expect(await s.uploader.tick()).toBe(4);
  });

  it('a PC with the wrong date asks again with the time Google gave', async () => {
    const wrong = Date.UTC(2020, 0, 1);
    const g = google({ tokenStatus: (a) => (claims(a).iat === NOW / 1000 ? 200 : 400) });
    const s = setup(g, () => wrong);
    writeFileSync(s.events, 'one\n');
    expect(await s.uploader.tick()).toBe(4);
    expect(g.signIns).toHaveLength(2);
  });
});
