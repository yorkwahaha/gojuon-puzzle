import {normalizeLesson} from '../src/lesson.js';
import {bearer, generateCode, handleClassroomRequest, json, preflight, readJson, roomRoute, sessionExpired} from './classroom-core.mjs';

export class ClassroomRoom {
  constructor(state) {
    this.storage = state.storage;
  }

  fetch(request) {
    return handleClassroomRequest(request, this.storage);
  }

  async alarm() {
    const session = await this.storage.get('session');
    if (sessionExpired(session, Date.now())) await this.storage.deleteAll();
  }
}

export default {
  async fetch(request, env) {
    const {path, code, action} = roomRoute(request);
    const {method} = request;
    if (method === 'OPTIONS') return preflight();

    const creating = method === 'POST' && path === '/rooms';
    const expected = {'': 'GET', '/join': 'POST', '/resume': 'POST', '/snapshot': 'PUT', '/end': 'POST'};
    const readingWriter = action === '/resume' && method === 'GET';
    if (!creating && (!code || (!readingWriter && method !== expected[action]))) return json(404, {error: 'not_found'});
    if (!creating && !bearer(request)) {
      return action === '/join' ? json(403, {error: 'invalid_invite'}) : json(401, {error: 'unauthorized'});
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'local';
    const {success} = await env.ROOM_LIMIT.limit({
      key: ip,
      delta: creating ? 50 : action === '/join' ? 5 : 1,
    });
    if (!success) return json(429, {error: 'rate_limited'}, {'Retry-After': '60'});

    const room = (id) => env.ROOMS.get(env.ROOMS.idFromName(id));
    if (!creating) return room(code).fetch(request);

    const parsed = await readJson(request);
    if (parsed.error) return parsed.error;
    const lesson = normalizeLesson(parsed.value);
    if (!lesson) return json(400, {error: 'invalid_lesson'});

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const url = new URL(request.url);
      const nextCode = generateCode();
      url.pathname = `/rooms/${nextCode}`;
      const response = await room(nextCode).fetch(new Request(url, {method: 'POST', body: JSON.stringify(lesson)}));
      if (response.status !== 409) return response;
    }
    return json(503, {error: 'busy'});
  },
};
