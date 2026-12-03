import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { uptime } from 'node:os';
import { basename } from 'node:path';

// What the lock needs to know about other processes. Real Windows in production; a fake in tests.
export interface ProcessProbe {
  pid: number;
  // Whether any process has this number now.
  isAlive(pid: number): boolean;
  // Whether that process is the same program as us (node.exe for the ICTServer service).
  // When this cannot be found out, it answers true: refusing to start is the safe mistake.
  isSameProgram(pid: number): boolean;
  // When this PC last started, in seconds since 1970.
  bootedAt(): number;
}

// Two boot times further apart than this mean the PC restarted since the lock was written.
// Generous, because the clock and the uptime counter are read a moment apart.
const SAME_BOOT_SECONDS = 120;

interface LockRecord {
  pid: number;
  bootedAt: number | null; // null for a lock written by an older server, which kept only the pid
}

// Spec 7.1: two copies would fight over the port and database, so only one may run.
//
// A lock left by a crash or a power cut must not stop the next start. Windows reuses process
// numbers quickly, so "some process has that number" is not enough: after the PC restarts the
// number can belong to anything (conhost.exe, svchost.exe...), and the ICTServer service would
// refuse to start every morning until someone deleted the file.
export function acquireSingleInstance(file: string, probe: ProcessProbe = systemProbe): () => void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, JSON.stringify({ pid: probe.pid, bootedAt: probe.bootedAt() }));
      closeSync(fd);
      return () => {
        try { unlinkSync(file); } catch { /* already gone */ }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const lock = readLock(file);
      if (lock && holderIsRunning(lock, probe)) {
        throw new Error(`Another ICT server is already running (pid ${lock.pid}).`, { cause: err });
      }
      unlinkSync(file); // stale lock from a crash or a power cut
    }
  }
  throw new Error('Could not take the single-instance lock.');
}

function holderIsRunning(lock: LockRecord, probe: ProcessProbe): boolean {
  // Our own pid means the lock was left by a killed copy that had the same pid (a fresh container).
  if (lock.pid === probe.pid) return false;
  if (lock.bootedAt !== null && Math.abs(lock.bootedAt - probe.bootedAt()) > SAME_BOOT_SECONDS) return false;
  return probe.isAlive(lock.pid) && probe.isSameProgram(lock.pid);
}

// The lock is JSON. A bare number is a lock written before boot times were kept.
function readLock(file: string): LockRecord | null {
  const text = readFileSync(file, 'utf8').trim();
  if (/^\d+$/.test(text)) return { pid: Number(text), bootedAt: null };
  try {
    const raw = JSON.parse(text) as { pid?: unknown; bootedAt?: unknown };
    const pid = Number(raw.pid);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return { pid, bootedAt: typeof raw.bootedAt === 'number' ? raw.bootedAt : null };
  } catch {
    return null; // a half-written or damaged lock holds nobody
  }
}

export const systemProbe: ProcessProbe = {
  pid: process.pid,
  isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
  isSameProgram(pid) {
    const name = programName(pid);
    return name === null || name === basename(process.execPath).toLowerCase();
  },
  bootedAt() {
    return Math.round(Date.now() / 1000 - uptime());
  },
};

// The program file name of a process, lower case, or null when it cannot be found out.
function programName(pid: number): string | null {
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
    return r.status === 0 ? r.stdout : null;
  };
  if (process.platform === 'win32') {
    // "node.exe","1234","Services","0","40,000 K", or an INFO line when there is no such process.
    const out = run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
    const m = out?.match(/^"([^"]+)","(\d+)"/m);
    return m && Number(m[2]) === pid ? m[1]!.toLowerCase() : null;
  }
  const out = run('ps', ['-p', String(pid), '-o', 'comm=']);
  return out?.trim() ? basename(out.trim()).toLowerCase() : null;
}
