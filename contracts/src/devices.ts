import { z } from 'zod';

export const DeviceKind = z.enum(['lab_pc', 'board']);
export type DeviceKind = z.infer<typeof DeviceKind>;

// New PCs and boards join the lab by themselves: nobody types or presses anything. Staff can lock the lab
// once every PC is in, so that no further device can join.
export const Joining = z.object({ open: z.boolean() });
export type Joining = z.infer<typeof Joining>;

export const DeviceEnrol = z.object({
  // The PC does not choose its own name: the server names it "Lab PC 7" or "Board 2", so a PC cannot
  // pass itself off as another one in the staff's list.
  kind: DeviceKind,
  appVersion: z.string().max(32),
});
export type DeviceEnrol = z.infer<typeof DeviceEnrol>;

export const DeviceEnrolResult = z.object({
  deviceId: z.string(),
  name: z.string(),
  token: z.string(),
  expiresAt: z.number(),
  serverId: z.string(),
  certFp: z.string().nullable(),
});
export type DeviceEnrolResult = z.infer<typeof DeviceEnrolResult>;

export const Device = z.object({
  id: z.string(),
  kind: DeviceKind,
  name: z.string(),
  status: z.enum(['active', 'retired']),
  appVersion: z.string().nullable(),
  lastSeen: z.number().nullable(),
  // The app on this PC spoke to the server in the last 45 seconds.
  connected: z.boolean(),
  // The student signed in on this PC right now. The name is null for a teacher who does not teach that class.
  student: z.object({ name: z.string().nullable(), className: z.string() }).nullable(),
  // A teacher has locked this screen: it shows "Look at your teacher" and nothing can be done on it.
  locked: z.boolean(),
  // The note a teacher put on this screen ("5 minutes left"), until the teacher takes it away.
  message: z.string().nullable(),
});

// Spec 4.2 "Devices": a teacher locks one screen, or every lab PC at once, to get the class to look up.
export const ScreenLock = z.object({ locked: z.boolean() });
export type ScreenLock = z.infer<typeof ScreenLock>;
// A short note from the teacher, shown on top of the screen ("5 minutes left"). null takes it away.
export const MESSAGE_MAX = 200;
export const ScreenMessage = z.object({ text: z.string().trim().min(1).max(MESSAGE_MAX).nullable() });
export type ScreenMessage = z.infer<typeof ScreenMessage>;
// What a PC hears about its own screen. byTimetable: it is locked because no class has the lab right
// now (see the lock policy), not because a teacher pressed Lock; the screen says so.
// message: the teacher's note; a new id is a new note, even with the same words.
// restart: goes up by one each time a teacher restarts the app on this PC. The PC compares it with
// the number it heard first, so joining late or reconnecting never restarts it.
export const ScreenLockState = z.object({
  locked: z.boolean(),
  byTimetable: z.boolean(),
  message: z.object({ id: z.string(), text: z.string() }).nullable(),
  restart: z.number().int(),
});
export type ScreenLockState = z.infer<typeof ScreenLockState>;
// The live room a PC listens to for its own screen: "device:<its id>".
export const deviceRoom = (deviceId: string) => `device:${deviceId}`;

// Each lab PC and board tells the server "I am here" this often, signed in or not.
export const DEVICE_PING_MS = 15_000;
// Three missed pings and the PC shows as not connected.
export const CONNECTED_WITHIN_MS = 45_000;
export type Device = z.infer<typeof Device>;
