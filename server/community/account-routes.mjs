import { z } from 'zod';
import { uuid, username, password, displayName } from './schemas.mjs';

export async function accountRoutes({ path, method, req, url, json, actor }, { store, body, limit, accounts, options }) {
  function withNotice(work) {
    store.db.exec('SAVEPOINT social_notice');
    try {
      const result = work();
      store.db.exec('RELEASE social_notice');
      return result;
    } catch (error) {
      store.db.exec('ROLLBACK TO social_notice; RELEASE social_notice');
      throw error;
    }
  }
  if (path === '/api/auth/me' && method === 'GET') {
    json(200, { user: accounts.profile(actor.id) });
    return true;
  }
  if (path === '/api/auth/logout' && method === 'POST') {
    accounts.logout(actor);
    json(200, { ok: true });
    return true;
  }
  if (path === '/api/auth/profile' && method === 'POST') {
    const p = z
      .object({ displayName, bio: z.string().trim().max(300), city: z.string().trim().max(80) })
      .strict()
      .parse(await body(req));
    json(200, { user: accounts.updateProfile(actor.id, p) });
    return true;
  }
  if (path === '/api/auth/password' && method === 'POST') {
    limit(`password:${actor.id}`, 5, 15 * 60000);
    const p = z
      .object({ oldPassword: z.string().min(1).max(128), password })
      .strict()
      .parse(await body(req));
    json(200, await accounts.changePassword(actor, p));
    return true;
  }
  if (path === '/api/auth/invitations' && method === 'POST') {
    limit(`invite:${actor.id}`, 10);
    json(201, accounts.invite(actor));
    return true;
  }
  if (path === '/api/social/overview' && method === 'GET') {
    json(200, accounts.overview(actor.id));
    return true;
  }
  if (path === '/api/social/unread' && method === 'GET') {
    json(200, accounts.unread(actor.id));
    return true;
  }
  const readMessages = path.match(/^\/api\/social\/messages\/([^/]+)\/read$/);
  if (readMessages && method === 'POST') {
    limit(`message-read:${actor.id}`, 120);
    const p = z
      .object({ through: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) })
      .strict()
      .parse(await body(req));
    json(200, accounts.readMessages(actor.id, uuid.parse(readMessages[1]), p.through));
    return true;
  }
  if (path === '/api/social/contacts' && method === 'POST') {
    limit(`contact:${actor.id}`, 10);
    const p = z
      .object({ username })
      .strict()
      .parse(await body(req));
    withNotice(() => {
      accounts.request(actor.id, p.username);
      const recipient = store.db
        .prepare('SELECT id FROM users WHERE username=?')
        .get(p.username);
      options.notifications?.publish(
        recipient.id,
        {
          kind: 'friend',
          title: '新的联系人申请',
          body: `${actor.displayName} 请求添加你为联系人。`,
          target: { type: 'contacts' },
        },
        'friend:' +
          actor.id +
          ':' +
          recipient.id +
          ':' +
          store.db
            .prepare('SELECT created_at FROM contacts WHERE requester=? AND (a=? OR b=?)')
            .get(actor.id, recipient.id, recipient.id).created_at,
      );
    });
    json(201, { ok: true });
    return true;
  }
  const contact = path.match(/^\/api\/social\/contacts\/([^/]+)$/);
  if (contact) {
    const other = uuid.parse(contact[1]);
    if (method === 'POST') {
      const p = z
        .object({ accept: z.boolean() })
        .strict()
        .parse(await body(req));
      accounts.respond(actor.id, other, p.accept);
      json(200, { ok: true });
      return true;
    }
    if (method === 'DELETE') {
      accounts.removeContact(actor.id, other);
      json(200, { ok: true });
      return true;
    }
  }
  const messages = path.match(/^\/api\/social\/messages\/([^/]+)$/);
  if (messages) {
    const other = uuid.parse(messages[1]);
    if (method === 'GET') {
      const before = z.coerce
        .number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER)
        .parse(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
      json(200, { messages: accounts.messages(actor.id, other, before) });
      return true;
    }
    if (method === 'POST') {
      limit(`message:${actor.id}`, 40);
      const p = z
        .object({ id: uuid, content: z.string().trim().min(1).max(5000) })
        .strict()
        .parse(await body(req));
      const sent = withNotice(() => {
        const messages = accounts.send(actor.id, other, p);
        options.notifications?.publish(
          other,
          {
            kind: 'contact',
            title: actor.displayName + ' 发来消息',
            body: p.content.slice(0, 1200),
            target: { type: 'contact', contactId: actor.id },
          },
          'message:' + actor.id + ':' + p.id,
        );
        return messages;
      });
      json(201, { messages: sent });
      return true;
    }
  }
  if (path === '/api/social/location') {
    if (method === 'POST') {
      limit(`location:${actor.id}`, 10);
      const p = z
        .object({
          latitude: z.number().min(-90).max(90),
          longitude: z.number().min(-180).max(180),
          accuracy: z.number().min(0).max(10000000),
          ttlMinutes: z.union([z.literal(15), z.literal(60)]),
        })
        .strict()
        .parse(await body(req));
      accounts.shareLocation(actor.id, p);
      json(200, { ok: true });
      return true;
    }
    if (method === 'DELETE') {
      accounts.stopLocation(actor.id);
      json(200, { ok: true });
      return true;
    }
  }
  return false;
}
