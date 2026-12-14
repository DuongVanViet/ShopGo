import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { customerAccess } from '../../common/access';
import { CurrentActor, Actor } from '../../common/context';
import { fail, must } from '../../common/errors';
import { id, parse, uuid } from '../../common/validation';
import { Db, one, rows } from '../../database/db';
import { ENV, Env } from '../../config/env';
import { AuthService } from '../auth/auth.service';
import { accentSource, accentTarget } from '../catalog/catalog.service';
import { sellableOffers } from '../catalog/lot-stock';
import { readShoppingImage } from './shopping-reply';
import { fold } from './shopping-context';

const lookupSchema = z
  .object({
    kind: z.enum(['search', 'nearby', 'alternatives', 'diet', 'pair']).default('search'),
    term: z.string().trim().max(100).default(''),
    storeId: uuid.optional(),
    maxPrice: z.coerce.number().int().nonnegative().safe().optional(),
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    area: z.string().trim().max(120).optional(),
    subject: z.string().trim().max(100).optional(),
  })
  .strict()
  .refine((p) => (p.lat === undefined) === (p.lng === undefined));
@Controller('assistant')
export class CustomerToolsController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}
  @Get('offers')
  @Header('Cache-Control', 'private, no-store')
  async offers(@CurrentActor() actor: Actor, @Query() raw: unknown) {
    await customerAccess(this.db.pool, actor);
    const q = parse(lookupSchema, raw);
    if (['alternatives', 'pair', 'diet'].includes(q.kind) && !q.storeId)
      fail('STORE_REQUIRED', 'Bạn chọn cửa hàng trước nhé.', 400);
    if (!q.term && q.kind !== 'pair')
      fail('TERM_REQUIRED', 'Bạn nhập tên món hoặc nhãn cần tìm.', 400);
    const terms = fold(q.kind === 'diet' ? (q.subject ?? '') : q.term).match(/[a-z0-9]+/g) ?? [];
    if (!terms.length && !['pair', 'diet'].includes(q.kind))
      fail('TERM_REQUIRED', 'Bạn nhập tên món cần tìm.', 400);
    const label = 'translate(lower(s.name),$2,$3)';
    const match =
      "NOT EXISTS (SELECT 1 FROM unnest($4::text[]) w WHERE strpos(' '||regexp_replace(" +
      label +
      ",'[^a-z0-9]+',' ','g')||' ',' '||w||' ')=0)";
    const items = await rows(
      this.db.pool,
      `WITH target AS (
    SELECT DISTINCT p.category_id, p.id AS product_id FROM skus s JOIN products p ON p.id=s.product_id
    JOIN store_skus ss ON ss.sku_id=s.id AND ss.store_id=$1 WHERE $9='alternatives' AND ${match}
  ), basket AS (
    SELECT DISTINCT s.product_id FROM carts c JOIN cart_items ci ON ci.cart_id=c.id JOIN skus s ON s.id=ci.sku_id
    WHERE $9='pair' AND c.user_id=$11 AND c.store_id=$1 AND c.status='ACTIVE'
  ), related AS (
    SELECT s.product_id,count(DISTINCT o.id)::int AS times FROM orders o JOIN order_items oi ON oi.order_id=o.id
    JOIN skus s ON s.id=oi.sku_id WHERE $9='pair' AND o.store_id=$1 AND o.status='COMPLETED'
    AND EXISTS(SELECT 1 FROM order_items i JOIN skus si ON si.id=i.sku_id JOIN basket b ON b.product_id=si.product_id WHERE i.order_id=o.id)
    GROUP BY s.product_id
  ), matches AS (
    SELECT f.sku_id,s.name,s.unit,f.price,f.available,st.id AS store_id,st.name AS store_name,st.address,
    coalesce(r.times,0) AS related_count,CASE WHEN $6::float8 IS NOT NULL AND st.latitude IS NOT NULL AND st.longitude IS NOT NULL THEN
    round(6371000*acos(least(1.0,greatest(-1.0,sin(radians($6))*sin(radians(st.latitude))+cos(radians($6))*cos(radians(st.latitude))*cos(radians(st.longitude-$7::float8))))))::int END AS distance_meters,
    (${label}=$10) AS exact_name
    FROM (${sellableOffers}) f JOIN skus s ON s.id=f.sku_id JOIN products p ON p.id=s.product_id JOIN stores st ON st.id=f.store_id
    LEFT JOIN related r ON r.product_id=p.id
    WHERE ($1::uuid IS NULL OR st.id=$1) AND ($5::bigint IS NULL OR f.price<=$5)
    AND ($8::text IS NULL OR strpos(translate(lower(st.name||' '||st.address),$2,$3),$8)>0)
    AND ($6::float8 IS NULL OR (st.latitude IS NOT NULL AND st.longitude IS NOT NULL))
    AND CASE $9 WHEN 'alternatives' THEN p.category_id IN (SELECT category_id FROM target) AND p.id NOT IN (SELECT product_id FROM target)
      WHEN 'pair' THEN r.times>0 AND p.id NOT IN (SELECT product_id FROM basket)
      WHEN 'diet' THEN ${match} AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements($12::jsonb) required(labels)
        WHERE NOT EXISTS(SELECT 1 FROM regexp_split_to_table(translate(lower(p.description),$2,$3),'[;,|.\n]') tag
        WHERE trim(regexp_replace(trim(tag),'^(nhan|che do an|diet|labels?) *: *','')) IN(SELECT jsonb_array_elements_text(required.labels))))
      ELSE ${match} END
  ), ranked AS (SELECT *,row_number() OVER(PARTITION BY store_id ORDER BY exact_name DESC,price,sku_id) AS pos FROM matches)
    SELECT sku_id,name,unit,price,available,store_id,store_name,address,distance_meters FROM ranked WHERE $9<>'nearby' OR pos=1 ORDER BY distance_meters NULLS LAST,related_count DESC,exact_name DESC,price,store_id,sku_id LIMIT 8`,
      [
        q.storeId ?? null,
        accentSource,
        accentTarget,
        terms,
        q.maxPrice ?? null,
        q.lat ?? null,
        q.lng ?? null,
        q.area ? fold(q.area) : null,
        q.kind,
        fold(q.term),
        actor.id,
        JSON.stringify(fold(q.term).split('|').map(dietLabels)),
      ],
    );
    return { items };
  }
  @Get('my-orders')
  @Header('Cache-Control', 'private, no-store')
  async orders(@CurrentActor() actor: Actor, @Query() raw: unknown) {
    await customerAccess(this.db.pool, actor);
    const q = parse(
      z
        .object({
          purpose: z.enum(['status', 'reorder', 'support']),
          lastWeek: z.enum(['true', 'false']).optional(),
          code: z.string().trim().min(4).max(80).optional(),
        })
        .strict(),
      raw,
    );
    return {
      items: await rows(
        this.db.pool,
        `SELECT o.id,o.code,o.status,o.created_at,o.store_id,st.name AS store_name,fs.starts_at,fs.ends_at
    FROM orders o JOIN stores st ON st.id=o.store_id JOIN fulfillment_slots fs ON fs.id=o.slot_id
    WHERE o.user_id=$1 AND ($2<>'reorder' OR o.status='COMPLETED') AND ($3::text IS NULL OR left(upper(o.code),length($3))=upper($3))
    AND (NOT $4 OR (o.created_at AT TIME ZONE st.timezone>=date_trunc('week',now() AT TIME ZONE st.timezone)-interval '7 days'
    AND o.created_at AT TIME ZONE st.timezone<date_trunc('week',now() AT TIME ZONE st.timezone)))
    ORDER BY CASE WHEN $2='status' AND o.status IN ('CONFIRMED','PICKING','READY','PENDING_PAYMENT') THEN 0 ELSE 1 END,o.created_at DESC,o.id DESC LIMIT 8`,
        [actor.id, q.purpose, q.code ?? null, q.lastWeek === 'true'],
      ),
    };
  }
  @Get('purchase-cycle') async cycle(@CurrentActor() actor: Actor, @Query() raw: unknown) {
    const { term } = parse(z.object({ term: z.string().trim().min(1).max(100) }).strict(), raw);
    await customerAccess(this.db.pool, actor);
    return one(
      this.db.pool,
      `WITH bought AS (SELECT DISTINCT (o.completed_at AT TIME ZONE st.timezone)::date AS day
    FROM orders o JOIN stores st ON st.id=o.store_id JOIN order_items i ON i.order_id=o.id WHERE o.user_id=$1 AND o.status='COMPLETED'
    AND o.completed_at>=now()-interval '1 year' AND strpos(' '||regexp_replace(translate(lower(i.name),$2,$3),'[^a-z0-9]+',' ','g')||' ',' '||$4||' ')>0),
    gaps AS (SELECT day-lag(day) OVER(ORDER BY day) AS gap FROM bought)
    SELECT CASE WHEN count(gap)>=2 THEN round(percentile_cont(0.5) WITHIN GROUP(ORDER BY gap))::int END AS days FROM gaps`,
      [actor.id, accentSource, accentTarget, fold(term)],
    );
  }
  @Get('reminders') async reminders(@CurrentActor() actor: Actor) {
    await customerAccess(this.db.pool, actor);
    return {
      items: await rows(
        this.db.pool,
        'SELECT id,label,days,next_at FROM shopping_reminders WHERE user_id=$1 ORDER BY next_at,id',
        [actor.id],
      ),
    };
  }
  @Put('reminders') async remind(@CurrentActor() actor: Actor, @Body() raw: unknown) {
    const q = parse(
      z
        .object({
          label: z.string().trim().min(1).max(100),
          days: z.number().int().min(1).max(365),
        })
        .strict(),
      raw,
    );
    return this.db.tx(async (tx) => {
      await customerAccess(tx, actor);
      return one(
        tx,
        `INSERT INTO shopping_reminders(user_id,label,normalized,days,next_at) VALUES($1,$2,$3,$4,now()+make_interval(days=>$4))
   ON CONFLICT(user_id,normalized) DO UPDATE SET label=excluded.label,days=excluded.days,next_at=CASE WHEN shopping_reminders.days=excluded.days THEN shopping_reminders.next_at ELSE excluded.next_at END RETURNING id,days,label,next_at`,
        [actor.id, q.label, fold(q.label), q.days],
      );
    });
  }
  @Delete('reminders/:id') async cancel(@CurrentActor() actor: Actor, @Param('id') key: string) {
    await customerAccess(this.db.pool, actor);
    return must(
      await one(
        this.db.pool,
        'DELETE FROM shopping_reminders WHERE id=$1 AND user_id=$2 RETURNING id',
        [id(key), actor.id],
      ),
    );
  }
  @Post('image-draft')
  @UseInterceptors(
    FileInterceptor('image', { limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 0 } }),
  )
  async image(
    @CurrentActor() actor: Actor,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string },
  ) {
    await customerAccess(this.db.pool, actor);
    if (
      !file ||
      !(
        (file.mimetype === 'image/jpeg' &&
          file.buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) ||
        (file.mimetype === 'image/png' &&
          file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
      )
    )
      fail('INVALID_IMAGE', 'Chọn ảnh JPEG hoặc PNG tối đa 4 MB.', 422);
    if (!this.env.GEMINI_API_KEY)
      fail(
        'VISION_UNAVAILABLE',
        'Đọc ảnh cần cấu hình Gemini trên máy chủ. Bạn vẫn có thể nhập danh sách.',
        503,
      );
    if (!(await this.db.tx((tx) => this.auth.rate(tx, 'image-draft:' + actor.id, 5, 60))))
      fail('RATE_LIMITED', 'Vui lòng chờ trước khi gửi thêm ảnh.', 429);
    try {
      return { draft: await readShoppingImage(this.env, file.buffer, file.mimetype) };
    } catch {
      fail(
        'IMAGE_UNREADABLE',
        'Mầm chưa đọc được ảnh này. Bạn thử ảnh rõ hơn hoặc nhập tên món.',
        422,
      );
    }
  }
}
function dietLabels(term: string) {
  if (/^(an chay|vegetarian)$/.test(term))
    return ['an chay', 'chay', 'thuan chay', 'vegetarian', 'vegan'];
  if (/^(thuan chay|vegan)$/.test(term)) return ['thuan chay', 'vegan'];
  if (/^(khong gluten|gluten free|gluten-free)$/.test(term))
    return ['khong gluten', 'gluten-free', 'gluten free'];
  return [term, term.replace(/^khong /, 'khong chua ')];
}
