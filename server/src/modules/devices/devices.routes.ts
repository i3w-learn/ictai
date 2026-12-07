import type { FastifyInstance } from 'fastify';
import { asStaff, route } from '../../core/route.js';
import { scopeOf } from '../../core/scope.js';
import type { DeviceEnrolmentService } from './device-enrolment.service.js';
import type { ScreenLocks } from './screen-locks.js';

export function deviceRoutes(app: FastifyInstance, deps: { enrolment: DeviceEnrolmentService; locks: ScreenLocks }) {
  const { enrolment, locks } = deps;
  route(app, 'GET /api/v1/devices/joining', () => enrolment.joining());
  route(app, 'PUT /api/v1/devices/joining', ({ body, principal }) => enrolment.setJoining(asStaff(principal), body.open));
  route(app, 'PUT /api/v1/devices/lock', ({ body, principal }) => {
    const staff = asStaff(principal);
    locks.setAll(staff, body.locked);
    return enrolment.list(scopeOf(staff));
  });
  route(app, 'PUT /api/v1/devices/:id/lock', ({ params, body, principal }) => {
    const staff = asStaff(principal);
    locks.setOne(staff, params.id, body.locked);
    return enrolment.list(scopeOf(staff));
  });
  // The other things a teacher does to lab PCs from the Devices panel. Each answers with the fresh list.
  const thenList = (staff: ReturnType<typeof asStaff>) => enrolment.list(scopeOf(staff));
  route(app, 'PUT /api/v1/devices/message', ({ body, principal }) => {
    const staff = asStaff(principal);
    locks.messageAll(staff, body.text);
    return thenList(staff);
  });
  route(app, 'PUT /api/v1/devices/:id/message', ({ params, body, principal }) => {
    const staff = asStaff(principal);
    locks.messageOne(staff, params.id, body.text);
    return thenList(staff);
  });
  route(app, 'POST /api/v1/devices/sign-out', ({ principal }) => {
    const staff = asStaff(principal);
    locks.signOutAll(staff);
    return thenList(staff);
  });
  route(app, 'POST /api/v1/devices/:id/sign-out', ({ params, principal }) => {
    const staff = asStaff(principal);
    locks.signOutOne(staff, params.id);
    return thenList(staff);
  });
  route(app, 'POST /api/v1/devices/restart', ({ principal }) => {
    const staff = asStaff(principal);
    locks.restartAll(staff);
    return thenList(staff);
  });
  route(app, 'POST /api/v1/devices/:id/restart', ({ params, principal }) => {
    const staff = asStaff(principal);
    locks.restartOne(staff, params.id);
    return thenList(staff);
  });
  // The check that this is an enrolled device has already moved its "last seen" time; nothing more to do.
  route(app, 'POST /api/v1/devices/ping', () => undefined);
  route(app, 'DELETE /api/v1/devices/:id', ({ params, principal }) => enrolment.remove(asStaff(principal), params.id));
  route(app, 'GET /api/v1/devices', ({ principal }) => enrolment.list(scopeOf(asStaff(principal))));
  route(app, 'POST /api/v1/auth/device/enrol', ({ body, req }) => enrolment.enrol(body, req.ip));
}
