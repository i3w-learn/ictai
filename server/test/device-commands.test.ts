import { describe, expect, it } from 'vitest';
import { openRelay, testServer } from './helpers.js';

// Two lab PCs and a board. Asha is signed in on a third lab PC, and listens to its screen room.
async function lab() {
  const t = await testServer();
  const teacher = t.auth(await t.login('teacher', 'teacher-pass'));
  const admin = t.auth(await t.login('admin', 'admin-pass'));
  let n = 0;
  const join = async (kind: 'lab_pc' | 'board') => {
    const res = await t.app.inject({ method: 'POST', url: '/api/v1/auth/device/enrol', payload: { kind, appVersion: '0.1.0' }, remoteAddress: `10.8.0.${++n}` });
    return res.json() as { deviceId: string; token: string };
  };
  const pc1 = await join('lab_pc');
  const pc2 = await join('lab_pc');
  const board = await join('board');

  const c7 = (await t.app.inject({ method: 'POST', url: '/api/v1/classes', headers: admin, payload: { name: '7' } })).json();
  const asha = (await t.app.inject({ method: 'POST', url: '/api/v1/students', headers: admin, payload: { name: 'Asha', classId: c7.id, rollNo: '1' } })).json();
  const ashaToken = await t.studentToken(asha.id);
  const ashaPc = t.db.prepare("SELECT device_id FROM sessions WHERE kind = 'student'").pluck().get() as string;

  const call = (who: object, method: 'PUT' | 'POST', url: string, payload?: object) =>
    t.app.inject({ method, url, headers: who as Record<string, string>, ...(payload ? { payload } : {}) });
  const messageOne = (who: object, id: string, text: string | null) => call(who, 'PUT', `/api/v1/devices/${id}/message`, { text });
  const messageAll = (who: object, text: string | null) => call(who, 'PUT', '/api/v1/devices/message', { text });
  const signOutOne = (who: object, id: string) => call(who, 'POST', `/api/v1/devices/${id}/sign-out`);
  const signOutAll = (who: object) => call(who, 'POST', '/api/v1/devices/sign-out');
  const restartOne = (who: object, id: string) => call(who, 'POST', `/api/v1/devices/${id}/restart`);
  const restartAll = (who: object) => call(who, 'POST', '/api/v1/devices/restart');
  const studentsSignedIn = () => t.db.prepare("SELECT COUNT(*) FROM sessions WHERE kind = 'student'").pluck().get() as number;
  return { ...t, teacher, admin, pc1, pc2, board, ashaToken, ashaPc, messageOne, messageAll, signOutOne, signOutAll, restartOne, restartAll, studentsSignedIn };
}

const messages = (list: { name: string; message: string | null }[]) => Object.fromEntries(list.filter((d) => d.message).map((d) => [d.name, d.message]));

describe('A note on the screen', () => {
  it('puts a note on one PC, shows it in the list, and takes it away', async () => {
    const { teacher, pc1, messageOne } = await lab();
    const res = await messageOne(teacher, pc1.deviceId, '  5 minutes left  ');
    expect(res.statusCode).toBe(200);
    expect(messages(res.json())).toEqual({ 'Lab PC 1': '5 minutes left' });
    expect(messages((await messageOne(teacher, pc1.deviceId, null)).json())).toEqual({});
  });

  it('puts the same note on every lab PC but not the board, and takes every note away', async () => {
    const { teacher, messageAll } = await lab();
    const list = (await messageAll(teacher, 'Save your work')).json();
    expect(Object.keys(messages(list)).sort()).toEqual(['Lab PC 1', 'Lab PC 2', 'Lab PC 3']);
    expect(messages((await messageAll(teacher, null)).json())).toEqual({});
  });

  it('tells the PC at once, and a new note with the same words is a new note', async () => {
    const { app, auth, teacher, pc1, messageOne } = await lab();
    const pc = await openRelay(app, auth(pc1.token));
    pc.ws.send(JSON.stringify({ t: 'join', room: `device:${pc1.deviceId}` }));
    expect((await pc.next('state')).p).toEqual({ locked: false, byTimetable: false, message: null, restart: 0 });
    let before = pc.got.length;
    await messageOne(teacher, pc1.deviceId, 'Hands up');
    const first = (await pc.next('state', before)).p.message;
    expect(first).toMatchObject({ text: 'Hands up' });
    before = pc.got.length;
    await messageOne(teacher, pc1.deviceId, 'Hands up');
    const second = (await pc.next('state', before)).p.message;
    expect(second.text).toBe('Hands up');
    expect(second.id).not.toBe(first.id);
    before = pc.got.length;
    await messageOne(teacher, pc1.deviceId, null);
    expect((await pc.next('state', before)).p.message).toBeNull();
    pc.ws.terminate();
  });

  it('refuses an empty note, a very long one, and the board', async () => {
    const { teacher, pc1, board, messageOne } = await lab();
    expect((await messageOne(teacher, pc1.deviceId, '   ')).statusCode).toBe(400);
    expect((await messageOne(teacher, pc1.deviceId, 'x'.repeat(201))).statusCode).toBe(400);
    expect((await messageOne(teacher, board.deviceId, 'Hello')).statusCode).toBe(404);
  });
});

describe('Signing a student out', () => {
  it('signs out the student on one PC: their sign-in stops working and their live connection is closed', async () => {
    const { app, auth, teacher, ashaToken, ashaPc, signOutOne, studentsSignedIn } = await lab();
    const pc = await openRelay(app, auth(ashaToken));
    pc.ws.send(JSON.stringify({ t: 'join', room: `device:${ashaPc}` }));
    await pc.next('state');
    const closed = new Promise<number>((r) => pc.ws.on('close', (code) => r(code)));

    const res = await signOutOne(teacher, ashaPc);
    expect(res.statusCode).toBe(200);
    expect(res.json().find((d: { id: string }) => d.id === ashaPc).student).toBeNull();
    expect(await closed).toBe(4401);
    expect(studentsSignedIn()).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: auth(ashaToken) })).statusCode).toBe(401);
  });

  it('keeps the PC in the lab, and leaves a teacher signed in elsewhere alone', async () => {
    const { app, teacher, ashaPc, signOutAll } = await lab();
    expect((await signOutAll(teacher)).statusCode).toBe(200);
    const list = (await app.inject({ method: 'GET', url: '/api/v1/devices', headers: teacher })).json();
    expect(list.find((d: { id: string }) => d.id === ashaPc).status).toBe('active');
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: teacher })).statusCode).toBe(200);
  });

  it('refuses the board and a PC that is not in the lab', async () => {
    const { teacher, board, signOutOne } = await lab();
    expect((await signOutOne(teacher, board.deviceId)).statusCode).toBe(404);
    expect((await signOutOne(teacher, '00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
  });
});

describe('Restarting the app', () => {
  it('tells the PC to restart before ending the sign-in there', async () => {
    const { app, auth, teacher, ashaToken, ashaPc, restartOne, studentsSignedIn } = await lab();
    const pc = await openRelay(app, auth(ashaToken));
    pc.ws.send(JSON.stringify({ t: 'join', room: `device:${ashaPc}` }));
    expect((await pc.next('state')).p.restart).toBe(0);
    const before = pc.got.length;
    expect((await restartOne(teacher, ashaPc)).statusCode).toBe(200);
    // The PC hears the new number while its sign-in still works, so it really restarts.
    expect((await pc.next('state', before)).p.restart).toBe(1);
    expect(studentsSignedIn()).toBe(0);
    pc.ws.terminate();
  });

  it('gives a PC that joins later the same number, so joining again does not restart it', async () => {
    const { app, auth, teacher, pc1, restartAll } = await lab();
    await restartAll(teacher);
    const pc = await openRelay(app, auth(pc1.token));
    pc.ws.send(JSON.stringify({ t: 'join', room: `device:${pc1.deviceId}` }));
    expect((await pc.next('state')).p.restart).toBe(1);
    pc.ws.terminate();
  });

  it('refuses the board', async () => {
    const { teacher, board, restartOne } = await lab();
    expect((await restartOne(teacher, board.deviceId)).statusCode).toBe(404);
  });
});

describe('Who may do it', () => {
  it('is for staff who may run a lesson, and goes in the activity log', async () => {
    const { app, auth, admin, teacher, pc1, messageOne, messageAll, signOutAll, restartOne, restartAll } = await lab();
    expect((await messageOne(auth(pc1.token), pc1.deviceId, 'hi')).statusCode).toBe(403);
    expect((await restartAll({})).statusCode).toBe(401);

    const ravi = (await app.inject({ method: 'POST', url: '/api/v1/staff', headers: admin, payload: { username: 'ravi', displayName: 'Ravi', password: 'ravi-pass1', classIds: [(await app.inject({ method: 'POST', url: '/api/v1/classes', headers: admin, payload: { name: '8' } })).json().id], subjects: ['Maths'] } })).json();
    await app.inject({ method: 'PATCH', url: `/api/v1/staff/${ravi.id}`, headers: admin, payload: { canHostLessons: false } });
    const raviToken = (await app.inject({ method: 'POST', url: '/api/v1/auth/staff', payload: { username: 'ravi', password: 'ravi-pass1' } })).json().token;
    expect((await signOutAll(auth(raviToken))).statusCode).toBe(403);

    await messageAll(teacher, 'Save your work');
    await restartOne(teacher, pc1.deviceId);
    await signOutAll(teacher);
    const log = (await app.inject({ method: 'GET', url: '/api/v1/audit', headers: admin })).json();
    expect(log[0]).toMatchObject({ action: 'screens.signout', detail: { screens: 1 } });
    expect(log[1]).toMatchObject({ action: 'screen.restart', targetName: 'Lab PC 1' });
    expect(log[2]).toMatchObject({ action: 'screens.message', detail: { screens: 3 } });
  });

  it('forgets the note and the restart number of a PC removed from the lab', async () => {
    const { app, teacher, pc1, messageOne } = await lab();
    await messageOne(teacher, pc1.deviceId, 'Hello');
    await app.inject({ method: 'DELETE', url: `/api/v1/devices/${pc1.deviceId}`, headers: teacher });
    expect((await messageOne(teacher, pc1.deviceId, 'Hello')).statusCode).toBe(404);
  });
});
