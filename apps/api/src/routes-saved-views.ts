import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SAVED_VIEW_KINDS, type SavedViewKind } from '@tradesoft/contracts';
import { ApiError, withClient, type ApiDeps } from './platform.ts';

const uuid = z.string().uuid();

const paramsSchema = z.object({
  id: uuid,
});

const createSavedViewSchema = z.object({
  kind: z.enum(SAVED_VIEW_KINDS),
  name: z.string().min(1).max(100),
  config: z.record(z.string(), z.unknown()),
  isShared: z.boolean().default(false),
});

const updateSavedViewSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  isShared: z.boolean().optional(),
});

function principalUserId(req: FastifyRequest): string {
  if (req.principal?.kind !== 'user') {
    throw new ApiError('AUTHZ_FORBIDDEN', 'Only a user session can access saved views');
  }
  return req.principal.userId;
}

export function registerSavedViewRoutes(app: FastifyInstance, deps: ApiDeps): void {
  // ------------------------------------------------------------- GET /saved-views
  app.get('/api/v1/saved-views', { config: { authenticated: true } }, async (req: FastifyRequest) => {
    const userId = principalUserId(req);

    const q = (req.query ?? {}) as Record<string, unknown>;
    const kind =
      typeof q.kind === 'string' && SAVED_VIEW_KINDS.includes(q.kind as SavedViewKind) ? q.kind : undefined;

    return withClient(deps.pool, async (c) => {
      const params: unknown[] = [userId];
      let query = `
          select id, owner_user_id, kind, name, config, is_shared,
                 created_at, updated_at
            from scan.saved_view
           where (owner_user_id = $1 or is_shared = true)
        `;
      if (kind) {
        params.push(kind);
        query += ` and kind = $${params.length}`;
      }
      query += ` order by updated_at desc`;

      const { rows } = await c.query<{
        id: string;
        owner_user_id: string;
        kind: SavedViewKind;
        name: string;
        config: Record<string, unknown>;
        is_shared: boolean;
        created_at: Date;
        updated_at: Date;
      }>(query, params);

      return {
        views: rows.map((r) => ({
          id: r.id,
          ownerUserId: r.owner_user_id,
          kind: r.kind,
          name: r.name,
          config: r.config,
          isShared: r.is_shared,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        })),
      };
    });
  });

  // ------------------------------------------------------------- POST /saved-views
  app.post(
    '/api/v1/saved-views',
    { config: { authenticated: true } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const body = createSavedViewSchema.parse(req.body);

      return withClient(deps.pool, async (c) => {
        try {
          const { rows } = await c.query<{
            id: string;
            owner_user_id: string;
            kind: SavedViewKind;
            name: string;
            config: Record<string, unknown>;
            is_shared: boolean;
            created_at: Date;
            updated_at: Date;
          }>(
            `insert into scan.saved_view (owner_user_id, kind, name, config, is_shared)
             values ($1, $2, $3, $4, $5)
             returning id, owner_user_id, kind, name, config, is_shared, created_at, updated_at`,
            [userId, body.kind, body.name, JSON.stringify(body.config), body.isShared],
          );

          const r = rows[0]!;
          const etag = `"${r.updated_at.getTime()}"`;
          reply.header('ETag', etag);
          reply.status(201);
          return {
            id: r.id,
            ownerUserId: r.owner_user_id,
            kind: r.kind,
            name: r.name,
            config: r.config,
            isShared: r.is_shared,
            createdAt: r.created_at.toISOString(),
            updatedAt: r.updated_at.toISOString(),
          };
        } catch (error) {
          const err = error as { code?: string };
          if (err.code === '23505') {
            throw new ApiError(
              'RESOURCE_CONFLICT',
              `A saved view named '${body.name}' already exists for kind '${body.kind}'`,
            );
          }
          throw error;
        }
      });
    },
  );

  // ------------------------------------------------------------- GET /saved-views/:id
  app.get(
    '/api/v1/saved-views/:id',
    { config: { authenticated: true } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = paramsSchema.parse(req.params);

      return withClient(deps.pool, async (c) => {
        const { rows } = await c.query<{
          id: string;
          owner_user_id: string;
          kind: SavedViewKind;
          name: string;
          config: Record<string, unknown>;
          is_shared: boolean;
          created_at: Date;
          updated_at: Date;
        }>(
          `select id, owner_user_id, kind, name, config, is_shared, created_at, updated_at
             from scan.saved_view
            where id = $1 and (owner_user_id = $2 or is_shared = true)`,
          [id, userId],
        );

        if (rows.length === 0) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Saved view not found: ${id}`);
        }

        const r = rows[0]!;
        const etag = `"${r.updated_at.getTime()}"`;
        reply.header('ETag', etag);

        if (req.headers['if-none-match'] === etag) {
          return reply.status(304).send();
        }

        return {
          id: r.id,
          ownerUserId: r.owner_user_id,
          kind: r.kind,
          name: r.name,
          config: r.config,
          isShared: r.is_shared,
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        };
      });
    },
  );

  // ------------------------------------------------------------- PUT /saved-views/:id
  app.put(
    '/api/v1/saved-views/:id',
    { config: { authenticated: true } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = paramsSchema.parse(req.params);
      const body = updateSavedViewSchema.parse(req.body);

      return withClient(deps.pool, async (c) => {
        // Read existing for ownership and concurrency check
        const { rows: existingRows } = await c.query<{
          id: string;
          owner_user_id: string;
          kind: SavedViewKind;
          name: string;
          config: Record<string, unknown>;
          is_shared: boolean;
          updated_at: Date;
        }>(
          `select id, owner_user_id, kind, name, config, is_shared, updated_at
             from scan.saved_view
            where id = $1`,
          [id],
        );

        if (existingRows.length === 0 || existingRows[0]!.owner_user_id !== userId) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Saved view not found: ${id}`);
        }

        const existing = existingRows[0]!;
        const currentEtag = `"${existing.updated_at.getTime()}"`;

        const ifMatch = req.headers['if-match'];
        if (ifMatch && ifMatch !== currentEtag && ifMatch !== '*') {
          throw new ApiError('PRECONDITION_FAILED', 'Saved view was modified by another request');
        }

        const newName = body.name ?? existing.name;
        const newConfig = body.config ? JSON.stringify(body.config) : JSON.stringify(existing.config);
        const newIsShared = body.isShared !== undefined ? body.isShared : existing.is_shared;

        try {
          const { rows } = await c.query<{
            id: string;
            owner_user_id: string;
            kind: SavedViewKind;
            name: string;
            config: Record<string, unknown>;
            is_shared: boolean;
            created_at: Date;
            updated_at: Date;
          }>(
            `update scan.saved_view
                set name = $2,
                    config = $3,
                    is_shared = $4,
                    updated_at = now()
              where id = $1
              returning id, owner_user_id, kind, name, config, is_shared, created_at, updated_at`,
            [id, newName, newConfig, newIsShared],
          );

          const r = rows[0]!;
          const newEtag = `"${r.updated_at.getTime()}"`;
          reply.header('ETag', newEtag);

          return {
            id: r.id,
            ownerUserId: r.owner_user_id,
            kind: r.kind,
            name: r.name,
            config: r.config,
            isShared: r.is_shared,
            createdAt: r.created_at.toISOString(),
            updatedAt: r.updated_at.toISOString(),
          };
        } catch (error) {
          const err = error as { code?: string };
          if (err.code === '23505') {
            throw new ApiError(
              'RESOURCE_CONFLICT',
              `A saved view named '${newName}' already exists for kind '${existing.kind}'`,
            );
          }
          throw error;
        }
      });
    },
  );

  // ------------------------------------------------------------- DELETE /saved-views/:id
  app.delete(
    '/api/v1/saved-views/:id',
    { config: { authenticated: true } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const userId = principalUserId(req);
      const { id } = paramsSchema.parse(req.params);

      return withClient(deps.pool, async (c) => {
        const { rowCount } = await c.query(
          `delete from scan.saved_view where id = $1 and owner_user_id = $2`,
          [id, userId],
        );

        if (!rowCount || rowCount === 0) {
          throw new ApiError('RESOURCE_NOT_FOUND', `Saved view not found: ${id}`);
        }

        return reply.status(204).send();
      });
    },
  );
}
