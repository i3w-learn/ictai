import { randomUUID } from 'node:crypto';
import { deviceRoom, type StaffPrincipal } from '@ict/contracts';
import type { AuditLog } from '../../core/audit.js';
import { AppError } from '../../core/errors.js';
import type { Relay } from '../../relay/relay.js';
import type { SessionRepository } from '../auth/session.repository.js';
import type { DeviceRepository } from './device.repository.js';

// Spec 4.2: a teacher locks one screen, or every lab PC at once. A locked PC shows "Look at your
// teacher" over everything until it is unlocked.
// The locks are kept in memory only, on purpose: the Server PC is switched off at night, so no screen
// is still locked the next morning because someone forgot to unlock it.
// The same room carries the other things a teacher does to a lab PC from the Devices panel: a short
// note on the screen, signing the student out, and restarting the app. These too live in memory only.
export class ScreenLocks {
  private readonly locked = new Set<string>();
  private readonly messages = new Map<string, { id: string; text: string }>();
  private readonly restarts = new Map<string, number>();
  // True while the lab is locked because the timetable has no class in it (see lock-policy.ts) and no
  // teacher has locked or unlocked every screen by hand since.
  private byPolicy = false;

  constructor(
    private readonly devices: DeviceRepository,
    private readonly relay: Relay,
    private readonly audit: AuditLog,
    private readonly sessions: SessionRepository,
  ) {
    relay.register({
      prefix: 'device',
      // A PC hears about its own screen only: as itself before anyone signs in, and as the student on it after.
      canJoin: (p, deviceId) => (p.kind === 'device' || p.kind === 'student') && p.deviceId === deviceId,
      snapshot: (_p, deviceId) => ({
        locked: this.locked.has(deviceId),
        byTimetable: this.byPolicy && this.locked.has(deviceId),
        message: this.messages.get(deviceId) ?? null,
        restart: this.restarts.get(deviceId) ?? 0,
      }),
    });
  }

  has(deviceId: string): boolean {
    return this.locked.has(deviceId);
  }

  messageOf(deviceId: string): string | null {
    return this.messages.get(deviceId)?.text ?? null;
  }

  // A note on one lab PC's screen ("5 minutes left"), or null to take it away.
  messageOne(by: StaffPrincipal, deviceId: string, text: string | null) {
    this.mustBeLabPc(deviceId);
    this.putMessage(deviceId, text);
    this.audit.record({ kind: 'staff', id: by.userId }, text ? 'screen.message' : 'screen.message.clear', deviceId, {});
  }

  // The same note on every lab PC, or every note taken away.
  messageAll(by: StaffPrincipal, text: string | null) {
    const ids = text ? this.labPcs() : [...this.messages.keys()];
    for (const id of ids) this.putMessage(id, text);
    this.audit.record({ kind: 'staff', id: by.userId }, text ? 'screens.message' : 'screens.message.clear', null, { screens: ids.length });
  }

  // The student on this lab PC is signed out at once and the PC goes back to the sign-in screen.
  // The PC's own lab pass stays, so it is still in the lab and can be locked.
  signOutOne(by: StaffPrincipal, deviceId: string) {
    this.mustBeLabPc(deviceId);
    this.signOut(deviceId);
    this.audit.record({ kind: 'staff', id: by.userId }, 'screen.signout', deviceId, {});
  }

  signOutAll(by: StaffPrincipal) {
    const ids = this.labPcs().filter((id) => this.signOut(id));
    this.audit.record({ kind: 'staff', id: by.userId }, 'screens.signout', null, { screens: ids.length });
  }

  // For a PC whose screen is stuck: the app on it starts again, as if it had been closed and opened.
  // The student there signs in again.
  restartOne(by: StaffPrincipal, deviceId: string) {
    this.mustBeLabPc(deviceId);
    this.restart(deviceId);
    this.audit.record({ kind: 'staff', id: by.userId }, 'screen.restart', deviceId, {});
  }

  restartAll(by: StaffPrincipal) {
    const ids = this.labPcs();
    for (const id of ids) this.restart(id);
    this.audit.record({ kind: 'staff', id: by.userId }, 'screens.restart', null, { screens: ids.length });
  }

  setOne(by: StaffPrincipal, deviceId: string, locked: boolean) {
    if (!this.devices.isActive(deviceId)) throw new AppError(404, 'NOT_FOUND', 'That device is not in the lab.');
    this.put(deviceId, locked);
    this.audit.record({ kind: 'staff', id: by.userId }, locked ? 'screen.lock' : 'screen.unlock', deviceId, {});
  }

  // Locking is for the students' PCs; a board is locked on its own line. Unlocking opens everything.
  setAll(by: StaffPrincipal, locked: boolean) {
    const ids = locked ? this.devices.list().filter((d) => d.kind === 'lab_pc').map((d) => d.id) : [...this.locked];
    this.putAll(ids, locked, false);
    this.audit.record({ kind: 'staff', id: by.userId }, locked ? 'screens.lock' : 'screens.unlock', null, { screens: ids.length });
  }

  // The timetable locks the students' PCs, or opens every screen. Nobody pressed a button, so the
  // activity log names the system. Nothing is written when no screen changed.
  setAllByPolicy(locked: boolean) {
    const ids = locked ? this.devices.list().filter((d) => d.kind === 'lab_pc').map((d) => d.id) : [...this.locked];
    const changed = this.putAll(ids, locked, locked);
    if (changed.length) this.audit.record({ kind: 'system', id: null }, locked ? 'screens.autolock' : 'screens.autounlock', null, { screens: changed.length });
  }

  lockedByPolicy(): boolean {
    return this.byPolicy;
  }

  // A PC that joins the lab while the timetable has it locked is locked like the rest.
  joined(deviceId: string, kind: 'lab_pc' | 'board') {
    if (this.byPolicy && kind === 'lab_pc') this.put(deviceId, true);
  }

  // A PC taken out of the lab is forgotten here too.
  forget(deviceId: string) {
    this.locked.delete(deviceId);
    this.messages.delete(deviceId);
    this.restarts.delete(deviceId);
  }

  // Locks or opens many screens at once and notes who did it (the timetable or a person). The note
  // is set first, so each screen hears the right reason. A screen that stays locked but whose reason
  // changed is told again. Returns the screens that changed.
  private putAll(ids: string[], locked: boolean, byPolicy: boolean): string[] {
    const reasonChanged = byPolicy !== this.byPolicy;
    this.byPolicy = byPolicy;
    const changed = ids.filter((id) => this.put(id, locked));
    if (reasonChanged) for (const id of this.locked) if (!changed.includes(id)) this.relay.notify(deviceRoom(id));
    return changed;
  }

  // These commands are for the students' PCs. A board shows the lesson to the whole class and is
  // used by a teacher, so it is not sent notes, signed out or restarted from here.
  private mustBeLabPc(deviceId: string) {
    if (!this.devices.isActiveLabPc(deviceId)) throw new AppError(404, 'NOT_FOUND', 'That lab PC is not in the lab.');
  }

  private labPcs(): string[] {
    return this.devices.list().filter((d) => d.kind === 'lab_pc' && d.status === 'active').map((d) => d.id);
  }

  private putMessage(deviceId: string, text: string | null) {
    if (text) this.messages.set(deviceId, { id: randomUUID(), text });
    else if (!this.messages.delete(deviceId)) return;
    this.relay.notify(deviceRoom(deviceId));
  }

  // Ending the sign-in and then telling the room closes the student's live connection: the relay
  // finds the sign-in gone and tells that PC to sign in again. Returns whether anyone was signed in.
  private signOut(deviceId: string): boolean {
    const ended = this.sessions.deleteStudentsOnDevice(deviceId) > 0;
    if (ended) this.relay.notify(deviceRoom(deviceId));
    return ended;
  }

  // The PC must hear the new number before its sign-in ends: once the sign-in is gone, the relay
  // closes the student's connection, and the PC, joining again as itself, would take the new number
  // as the one it started with and never restart.
  private restart(deviceId: string) {
    this.restarts.set(deviceId, (this.restarts.get(deviceId) ?? 0) + 1);
    this.relay.notify(deviceRoom(deviceId));
    this.sessions.deleteStudentsOnDevice(deviceId);
  }

  private put(deviceId: string, locked: boolean): boolean {
    if (locked === this.locked.has(deviceId)) return false;
    if (locked) this.locked.add(deviceId);
    else this.locked.delete(deviceId);
    this.relay.notify(deviceRoom(deviceId));
    return true;
  }
}
