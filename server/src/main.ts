import { appendFileSync, mkdirSync } from 'node:fs';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { fileEventLog } from './core/event-log.js';
import { createContainer } from './container.js';
import { LibreOffice } from './modules/content/office.js';
import { MINUTE, systemClock } from './core/clock.js';
import { openDb } from './infra/db/index.js';
import { acquireSingleInstance } from './infra/lock.js';
import { createLogUploader, schoolFolder } from './infra/log-upload.js';
import { lanAddresses } from './infra/net/addresses.js';
import { startBeacon } from './infra/net/beacon.js';
import { acceptPrivateOnly } from './infra/net/private-only.js';
import { loadOrCreateTls } from './infra/net/tls.js';
import { consumeBootstrapAdmin } from './modules/auth/bootstrap-admin.js';
import { LlamaServerLlm } from './modules/ai/llm-client.js';
import { AiRuntime, nodeSpawner } from './modules/ai/runtime.js';
import { join } from 'node:path';

const config = loadConfig();

// Spec 7.1 startup order: lock, database + migrations, identity, TLS, API, beacon.
async function main() {
  mkdirSync(config.dataDir, { recursive: true });
  const release = acquireSingleInstance(config.lockFile);

  const db = openDb(config.dbFile);
  // Spec 9: the AI runtime starts on the first request, not at boot, so a missing kit never blocks the server.
  const runtime = new AiRuntime(config.ai, nodeSpawner(join(config.dataDir, 'ai.log')));
  // The diary of what happens in the lab (see `just logs`). Each line also goes to this terminal.
  const log = fileEventLog(join(config.dataDir, 'events.log'), systemClock, (line) => console.log(line));
  const c = createContainer({ db, now: systemClock, version: config.version, dataDir: config.dataDir, starterDir: config.starterDir, contentKey: config.contentKey, ai: { runtime, llm: new LlamaServerLlm(runtime) }, office: new LibreOffice(config.officeBin, join(config.dataDir, 'office')), log });
  c.aiQueue.start();
  // A class is told within seconds when the teacher showing them a video has gone quiet.
  setInterval(() => c.shows.sweep(), 5_000).unref();
  // The lab PCs lock when the timetable has no class in the lab, if the Super Admin switched that on.
  // Looked at now (a server started outside a period locks at once) and then every 15 seconds.
  let lockPolicyFailed = false;
  const lockByTimetable = () => {
    try {
      c.lockPolicy.tick();
      lockPolicyFailed = false;
    } catch (err) {
      // Said once, not every few seconds, until it works again.
      if (!lockPolicyFailed) log('lock.policy.failed', { why: err instanceof Error ? err.message : String(err) });
      lockPolicyFailed = true;
    }
  };
  setInterval(lockByTimetable, 15_000).unref();
  lockByTimetable();
  // However Node ends (crash included), take llama-server and its memory with it.
  process.on('exit', () => runtime.stop());
  if (config.devAdmin) await c.staffAuth.upsertAccount({ ...config.devAdmin, role: 'super_admin' });
  const bootstrap = await consumeBootstrapAdmin(config.bootstrapAdminFile, c.staffAuth);
  if (bootstrap !== 'none') log(`admin.bootstrap.${bootstrap}`);

  // Videos that came with the app go into the library. The folder is looked at again every few
  // seconds for as long as the server runs: on a new server there is nobody to own the videos until
  // the school makes its Super Admin, and videos may be put in the folder later.
  let startersFailed = false;
  const addStarters = async () => {
    try {
      await c.starter?.sync();
      startersFailed = false;
    } catch (err) {
      // Said once, not every few seconds, until it works again.
      if (!startersFailed) log('starter.video.failed', { why: err instanceof Error ? err.message : String(err) });
      startersFailed = true;
    }
  };
  setInterval(() => void addStarters(), 10_000).unref();
  void addStarters();

  // When the school has internet, the logs go to our bucket so we can see what went wrong there.
  // Most days there is none: then this does nothing. A server built without the key never sends.
  if (config.logUpload) {
    const service = config.serviceLogDir ? ['ict-server.out.log', 'ict-server.err.log', 'ict-server.wrapper.log'].map((f) => join(config.serviceLogDir!, f)) : [];
    createLogUploader({
      ...config.logUpload,
      files: [join(config.dataDir, 'events.log'), config.startupLog, join(config.dataDir, 'ai.log'), ...service],
      stateFile: join(config.dataDir, 'log-upload.json'),
      folder: () => {
        const id = c.identity.current();
        return schoolFolder(id.name, id.serverId);
      },
      now: systemClock,
      log,
    }).start(15 * MINUTE);
  }

  const { serverId } = c.identity.current();
  const tls = await loadOrCreateTls(config.tlsDir, serverId);
  c.identity.setCertFingerprint(tls.fingerprint);

  const app = buildApp(c, { https: { key: tls.key, cert: tls.cert }, logger: true });
  acceptPrivateOnly(app.server);
  try {
    await app.listen({ port: config.apiPort, host: '0.0.0.0' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new Error(`Port ${config.apiPort} is already used by another program. Close it, then start the server again.`, { cause: err });
    }
    throw err;
  }

  const beacon = await startBeacon({
    port: config.beaconPort,
    here: () => {
      const id = c.identity.current();
      return { serverId: id.serverId, schoolId: id.schoolId, name: id.name, addrs: lanAddresses(), port: config.apiPort, certFp: id.certFp };
    },
  });
  app.log.info({ serverId, certFp: tls.fingerprint, addrs: lanAddresses(), beacon: beacon.port, starterDir: config.starterDir }, 'ICT server ready');

  const stop = async () => {
    c.aiQueue.stop();
    runtime.stop();
    await c.aiQueue.idle();
    await beacon.close();
    await app.close();
    db.close();
    release();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  // Spec 7.1: startup errors go to startup.log next to the database.
  mkdirSync(config.dataDir, { recursive: true });
  appendFileSync(config.startupLog, `${new Date().toISOString()} ${err?.stack ?? err}\n`);
  console.error(err?.message ?? err);
  process.exit(1);
});
