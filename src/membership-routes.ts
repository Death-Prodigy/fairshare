import type { Request, Response, Router } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { digest, newToken } from './auth.js';
import { transaction } from './db.js';
import { RequestError } from './request-error.js';
import { id, parse } from './request-validation.js';

const inviteToken = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);

type GroupAdmin = {
  requireAdmin: (res: Response) => void;
  lockAdmin: (client: pg.PoolClient, res: Response) => Promise<string>;
  manageGroup: (res: Response, change: (client: pg.PoolClient, groupId: string) => Promise<void>) => Promise<void>;
};

export function registerMembershipRoutes(router: Router, db: pg.Pool, {
  requireAdmin, lockAdmin, manageGroup
}: GroupAdmin) {
  router.post('/join', async (req, res) => {
    const { token } = parse(z.object({ token: inviteToken }), req.body);
    const key = digest(token);
    const group = await transaction(db, async client => {
      const { rows: [group] } = await client.query(
        `SELECT g.id, g.name FROM groups g JOIN invites i ON i.group_id = g.id
         WHERE i.digest = $1 AND i.expires_at > now() FOR UPDATE OF g`, [key]
      );
      if (!group) throw new RequestError(404, 'Ask a group admin for a new invite link.');
      const { rows: [invite] } = await client.query(
        'SELECT digest FROM invites WHERE digest = $1 AND expires_at > now()', [key]
      );
      if (!invite) throw new RequestError(404, 'Ask a group admin for a new invite link.');
      await client.query(
        `INSERT INTO memberships (group_id, account_id, role) VALUES ($1, $2, 'member')
         ON CONFLICT (group_id, account_id) DO UPDATE SET active = true, role = 'member' WHERE NOT memberships.active`,
        [group.id, res.locals.user.id]
      );
      return group;
    });
    res.json(group);
  });

  async function changeMember(req: Request, res: Response, role?: 'member' | 'admin') {
    const member = parse(id, req.params.member);
    await manageGroup(res, async (client, groupId) => {
      const { rows: [current] } = await client.query(
        'SELECT role FROM memberships WHERE group_id = $1 AND account_id = $2 AND active', [groupId, member]
      );
      if (!current) throw new RequestError(404, 'Refresh the group to see its current members.');
      if (current.role === 'admin' && role !== 'admin') {
        const { rowCount } = await client.query(
          "SELECT 1 FROM memberships WHERE group_id = $1 AND account_id <> $2 AND active AND role = 'admin' LIMIT 1",
          [groupId, member]
        );
        if (!rowCount) throw new RequestError(409, 'Make another member an admin first.');
      }
      await client.query(
        'UPDATE memberships SET active = $3, role = $4 WHERE group_id = $1 AND account_id = $2',
        [groupId, member, Boolean(role), role ?? 'member']
      );
      if (!role) {
        await client.query('DELETE FROM invites WHERE group_id = $1', [groupId]);
        await client.query(
          `DELETE FROM recurring_expenses r USING expenses e
           WHERE r.expense_id = e.id AND e.group_id = $1 AND (e.creator_id = $2
             OR e.payers @> jsonb_build_array(jsonb_build_object('user', $2::uuid))
             OR e.allocations @> jsonb_build_array(jsonb_build_object('user', $2::uuid)))`,
          [groupId, member]
        );
      }
    });
  }

  router.patch('/groups/:group/members/:member', async (req, res) => {
    const { role } = parse(z.object({ role: z.enum(['member', 'admin']) }), req.body);
    await changeMember(req, res, role);
  });

  router.delete('/groups/:group/members/:member', async (req, res) => {
    await changeMember(req, res);
  });

  router.post('/groups/:group/invites', async (_req, res) => {
    requireAdmin(res);
    const token = newToken();
    await transaction(db, async client => {
      const groupId = await lockAdmin(client, res);
      await client.query("INSERT INTO invites (digest, group_id, expires_at) VALUES ($1, $2, now() + interval '7 days')", [
        digest(token), groupId
      ]);
    });
    res.status(201).json({ token });
  });

  router.delete('/groups/:group/invites', async (_req, res) => {
    await manageGroup(res, async (client, groupId) => {
      await client.query('DELETE FROM invites WHERE group_id = $1', [groupId]);
    });
  });
}
