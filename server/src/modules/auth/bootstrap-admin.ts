import { existsSync, readFileSync, rmSync } from 'node:fs';
import { z } from 'zod';
import type { StaffAuthService } from './staff-auth.service.js';

const BootstrapAdmin = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(8).max(200),
  // Set only when IT re-runs the installer with /AdminPassword= on a PC that already has a school,
  // to get back into a Super Admin account whose password was forgotten.
  reset: z.boolean().default(false),
});

// created: a new Super Admin. kept: that username already exists, so nothing was changed.
// reset: the password was set on purpose (and the account switched back on).
export type BootstrapOutcome = 'none' | 'created' | 'kept' | 'reset';

// The installer drops this file with the first Super Admin's details. We act on it once and delete
// the file, so the password never stays on disk.
//
// An upgrade must never change an existing account: a school that changed its Super Admin's password,
// or switched that account off, keeps it that way. Only an explicit reset does that.
// Replaced by the signed field-person list in M4.
export async function consumeBootstrapAdmin(file: string, staffAuth: StaffAuthService): Promise<BootstrapOutcome> {
  if (!existsSync(file)) return 'none';
  try {
    const admin = BootstrapAdmin.parse(JSON.parse(readFileSync(file, 'utf8')));
    const account = { username: admin.username, password: admin.password, role: 'super_admin' as const };
    if (admin.reset) {
      await staffAuth.upsertAccount(account);
      return 'reset';
    }
    return (await staffAuth.createAccountIfMissing(account)) ? 'created' : 'kept';
  } finally {
    rmSync(file, { force: true });
  }
}
