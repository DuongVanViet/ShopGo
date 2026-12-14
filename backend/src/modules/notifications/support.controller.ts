import { Body, Controller, Get, Headers, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Db, one, rows } from '../../database/db';
import { Actor, CurrentActor } from '../../common/context';
import { admin, customerAccess, ownOrder, storeAccess } from '../../common/access';
import { must } from '../../common/errors';
import { idempotent } from '../../common/idempotency';
import { id, pageSchema, parse, uuid } from '../../common/validation';
import { paginate } from '../catalog/catalog.service';

@ApiBearerAuth()
@ApiTags('Support / Notifications')
@Controller()
export class SupportController {
  constructor(@Inject(Db) private readonly db: Db) {}
  @Post('support/cases') create(
    @CurrentActor() actor: Actor,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    const input = parse(
      z
        .object({
          orderId: uuid.optional(),
          category: z.enum(['ORDER', 'PAYMENT', 'RETURN', 'OTHER']),
          message: z.string().min(3).max(5000),
        })
        .strict(),
      body,
    );
    return this.db.tx(async (tx) => {
      if (input.orderId) await ownOrder(tx, actor, input.orderId);
      const insert = () =>
        one(
          tx,
          'INSERT INTO support_cases(user_id,order_id,category,message) VALUES($1,$2,$3,$4) RETURNING *',
          [actor.id, input.orderId ?? null, input.category, input.message],
        );
      return key ? idempotent(tx, actor.id, 'support.case.create', key, input, insert) : insert();
    });
  }
  @Get('stores/:storeId/support/cases') async storeCases(
    @CurrentActor() actor: Actor,
    @Param('storeId') store: string,
    @Query() raw: unknown,
  ) {
    const storeId = id(store),
      q = parse(pageSchema.strict(), raw);
    await storeAccess(this.db.pool, actor, storeId, ['MANAGER']);
    return paginate(
      await rows(
        this.db.pool,
        `SELECT sc.id,sc.message,sc.category,sc.created_at,o.code FROM support_cases sc JOIN orders o ON o.id=sc.order_id
      WHERE o.store_id=$1 AND ($2::uuid IS NULL OR (sc.created_at,sc.id)<(SELECT created_at,id FROM support_cases WHERE id=$2))
      ORDER BY sc.created_at DESC,sc.id DESC LIMIT $3`,
        [storeId, q.cursor ?? null, q.limit + 1],
      ),
      q.limit,
    );
  }
  @Get('support/cases') async list(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = parse(pageSchema.strict(), query);
    return paginate(
      await rows(
        this.db.pool,
        'SELECT * FROM support_cases WHERE user_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT $3',
        [actor.id, input.cursor ?? null, input.limit + 1],
      ),
      input.limit,
    );
  }
  @Get('notifications') async notifications(@CurrentActor() actor: Actor, @Query() query: unknown) {
    const input = parse(
      pageSchema
        .extend({
          category: z.enum(['updates', 'news', 'tracking']).optional(),
          unread: z.enum(['true', 'false']).optional(),
        })
        .strict(),
      query,
    );
    if (input.category) {
      await customerAccess(this.db.pool, actor);
      return paginate(
        await rows(
          this.db.pool,
          `WITH feed AS NOT MATERIALIZED (
        SELECT id,payload,read_at,created_at FROM notification_deliveries
        WHERE user_id=$1 AND (CASE WHEN payload ? 'orderId' THEN 'tracking' ELSE 'updates' END)=$2
        UNION ALL
        SELECT a.id,jsonb_build_object('type',a.kind,'title',a.title,'body',a.body),r.read_at,a.created_at
        FROM notification_announcements a LEFT JOIN notification_announcement_reads r
          ON r.announcement_id=a.id AND r.user_id=$1
        WHERE (CASE WHEN a.kind='news' THEN 'news' ELSE 'updates' END)=$2)
        SELECT * FROM feed WHERE (NOT $3::boolean OR read_at IS NULL) AND
        ($4::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM feed WHERE id=$4))
        ORDER BY created_at DESC,id DESC LIMIT $5`,
          [
            actor.id,
            input.category,
            input.unread === 'true',
            input.cursor ?? null,
            input.limit + 1,
          ],
        ),
        input.limit,
      );
    }
    return paginate(
      await rows(
        this.db.pool,
        `SELECT id,payload,read_at,created_at FROM notification_deliveries WHERE user_id=$1 AND
        ($2::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM notification_deliveries WHERE id=$2 AND user_id=$1))
        ORDER BY created_at DESC,id DESC LIMIT $3`,
        [actor.id, input.cursor ?? null, input.limit + 1],
      ),
      input.limit,
    );
  }
  @Put('notifications/:noticeId/read') async read(
    @CurrentActor() actor: Actor,
    @Param('noticeId') noticeId: string,
  ) {
    const notice = id(noticeId);
    return this.db.tx(async (tx) => {
      await customerAccess(tx, actor);
      const delivery = await one(
        tx,
        `UPDATE notification_deliveries SET read_at=coalesce(read_at,clock_timestamp())
        WHERE user_id=$1 AND id=$2 RETURNING read_at`,
        [actor.id, notice],
      );
      if (delivery) return delivery;
      return must(
        await one(
          tx,
          `INSERT INTO notification_announcement_reads(user_id,announcement_id)
        SELECT $1,id FROM notification_announcements WHERE id=$2
        ON CONFLICT(user_id,announcement_id) DO UPDATE SET read_at=notification_announcement_reads.read_at RETURNING read_at`,
          [actor.id, notice],
        ),
      );
    });
  }
  @Post('admin/announcements') publish(
    @CurrentActor() actor: Actor,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    admin(actor);
    const input = parse(
      z
        .object({
          kind: z.enum(['promotion', 'release', 'news']),
          title: z.string().trim().min(1).max(140),
          body: z.string().trim().min(1).max(5000),
        })
        .strict(),
      body,
    );
    return this.db.tx((tx) =>
      idempotent(tx, actor.id, 'announcement.publish', key, input, () =>
        one(
          tx,
          'INSERT INTO notification_announcements(kind,title,body,author_id) VALUES($1,$2,$3,$4) RETURNING id,created_at',
          [input.kind, input.title, input.body, actor.id],
        ),
      ),
    );
  }
}
