import 'reflect-metadata';
import { after as afterAll, before as beforeAll, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { INestApplication } from '@nestjs/common';
import { migrate, migrationFiles } from '../src/database/migrate';
import { Db, one } from '../src/database/db';
import { hash, hmac } from '../src/common/crypto';
import { JobsService } from '../src/jobs/jobs.service';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { ENV, Env } from '../src/config/env';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const schema = `shopgo_test_${randomUUID().replaceAll('-', '')}`;
const base =
  process.env.TEST_DATABASE_URL ?? 'postgresql://shopgo:shopgo_local_only@localhost:5433/shopgo';
const url = new URL(base);
url.searchParams.set('options', `-c search_path=${schema},public`);
let app: INestApplication, db: Db, root: Pool, uploadRoot: string;
const ids = {
  customer: randomUUID(),
  other: randomUUID(),
  picker: randomUUID(),
  counter: randomUUID(),
  manager: randomUUID(),
  admin: randomUUID(),
  store: randomUUID(),
  otherStore: randomUUID(),
  sku: randomUUID(),
  product: randomUUID(),
  slot: randomUUID(),
};
const tokens = {
  customer: 'test-customer-token',
  other: 'test-other-token',
  picker: 'test-picker-token',
  counter: 'test-counter-token',
  manager: 'test-manager-token',
  admin: 'test-admin-token',
};
type Role = keyof typeof tokens;
function api(role: Role = 'customer') {
  return {
    get: (p: string) =>
      request(app.getHttpServer()).get(`/api/v1${p}`).auth(tokens[role], { type: 'bearer' }),
    post: (p: string) =>
      request(app.getHttpServer()).post(`/api/v1${p}`).auth(tokens[role], { type: 'bearer' }),
    put: (p: string) =>
      request(app.getHttpServer()).put(`/api/v1${p}`).auth(tokens[role], { type: 'bearer' }),
    patch: (p: string) =>
      request(app.getHttpServer()).patch(`/api/v1${p}`).auth(tokens[role], { type: 'bearer' }),
  };
}
const key = () => randomUUID();
async function quote(role: Role = 'customer', voucherCode?: string) {
  const cart = (await api(role).get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
  const changed = (
    await api(role)
      .put(`/cart/items/${ids.sku}`)
      .send({ storeId: ids.store, quantity: 1, expectedVersion: cart.version })
      .expect(200)
  ).body.data;
  const response = await api(role)
    .post('/checkout/quotes')
    .send({
      cartId: cart.id,
      cartVersion: changed.version,
      slotId: ids.slot,
      ...(voucherCode ? { voucherCode } : {}),
    })
    .expect(201);
  assert.equal(
    response.body.data.onlinePaymentAvailable,
    app.get<Env>(ENV).PAYMENT_MODE !== 'disabled',
  );
  return {
    quoteId: response.body.data.id,
    paymentMethod: 'PAY_AT_PICKUP',
    expectedCartVersion: changed.version,
  };
}
async function order(role: Role = 'customer', online = false) {
  const payload = await quote(role);
  payload.paymentMethod = online ? 'ONLINE' : 'PAY_AT_PICKUP';
  const created = (
    await api(role).post('/orders').set('Idempotency-Key', key()).send(payload).expect(201)
  ).body.data;
  if (online || created.amountDueNow === 0) return created;
  const attempt = (
    await api(role)
      .post(`/orders/${created.id}/payment-attempts`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: created.version })
      .expect(201)
  ).body.data;
  return (
    await api(role)
      .post(`/orders/${created.id}/payment-attempts/${attempt.id}/confirm-sandbox`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: created.version })
      .expect(200)
  ).body.data;
}
async function ready(confirmed?: Awaited<ReturnType<typeof order>>) {
  let o = confirmed ?? (await order());
  o = (
    await api('picker')
      .post(`/stores/${ids.store}/orders/${o.id}/claim`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version })
      .expect(201)
  ).body.data;
  o = (
    await api('picker')
      .put(`/stores/${ids.store}/orders/${o.id}/picking-items/${o.items[0].id}`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version, barcode: 'BAR-TEST', pickedQuantity: 1 })
      .expect(200)
  ).body.data;
  return (
    await api('picker')
      .post(`/stores/${ids.store}/orders/${o.id}/ready`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version })
      .expect(201)
  ).body.data;
}
async function sandbox(o: any, status: 'PAID' | 'FAILED' = 'PAID', eventId = randomUUID()) {
  const attempt = (
    await api()
      .post(`/orders/${o.id}/payment-attempts`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version })
      .expect(201)
  ).body.data;
  const body = JSON.stringify({
    eventId,
    reference: attempt.providerReference,
    merchant: 'shopgo-local',
    amount: attempt.amount,
    currency: 'VND',
    status,
  });
  return { body, timestamp: String(Math.floor(Date.now() / 1000)), attempt };
}
function webhook(body: string, timestamp: string, signature?: string) {
  return request(app.getHttpServer())
    .post('/api/v1/webhooks/payments/sandbox')
    .set('Content-Type', 'application/json')
    .set('X-Webhook-Timestamp', timestamp)
    .set(
      'X-Webhook-Signature',
      signature ?? hmac(process.env.PAYMENT_WEBHOOK_SECRET!, `${timestamp}.${body}`),
    )
    .send(body);
}
describe('ShopGo PostgreSQL integration', () => {
  const registrationPassword = 'ShopGo-passphrase-2026!';
  const sellerRegistration = () => ({
    accountType: 'SELLER',
    storeName: 'Cửa hàng đăng ký thử',
    phone: '0901234567',
    email: 'seller@example.test',
    password: registrationPassword,
    address: { street: '25 Nguyễn Huệ', ward: 'Phường Bến Nghé', city: 'Thành phố Hồ Chí Minh' },
    location: {
      latitude: 10.7769,
      longitude: 106.7009,
      source: 'GPS',
      accuracyMeters: 8,
      confirmed: true,
    },
  });
  beforeAll(async () => {
    root = new Pool({ connectionString: base });
    await root.query(`CREATE SCHEMA ${schema}`);
    process.env.NODE_ENV = 'test';
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_SERVICE_URL;
    delete process.env.AI_SERVICE_TOKEN;
    delete process.env.RESEND_API_KEY;
    delete process.env.RESET_EMAIL_FROM;
    process.env.EMAIL_OTP_LOCAL = 'false';
    process.env.DATABASE_URL = url.toString();
    process.env.AUTH_SECRET = 'integration-secret-at-least-32-characters';
    process.env.OTP_MODE = 'local';
    process.env.PAYMENT_MODE = 'sandbox';
    process.env.PAYMENT_WEBHOOK_SECRET = 'integration-payment-secret-at-least-32';
    uploadRoot = await mkdtemp(join(tmpdir(), 'shopgo-product-images-'));
    process.env.UPLOAD_DIR = uploadRoot;
    await migrate(url.toString());
    await migrate(url.toString());
    const { createApp } = await import('../src/bootstrap');
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    db = app.get(Db);
  });
  afterAll(async () => {
    if (app) await app.close();
    if (root) {
      if (!/^shopgo_test_[a-f0-9]{32}$/.test(schema)) throw new Error('Unsafe test schema');
      await root.query(`DROP SCHEMA ${schema} CASCADE`);
      await root.end();
    }
    if (uploadRoot) await rm(uploadRoot, { recursive: true, force: true });
  });
  beforeEach(async () => {
    const tables = await root.query(
      "SELECT tablename FROM pg_tables WHERE schemaname=$1 AND tablename<>'schema_migrations'",
      [schema],
    );
    await root.query(
      `TRUNCATE ${tables.rows.map((r: any) => `"${schema}"."${r.tablename}"`).join(',')} CASCADE`,
    );
    await db.tx(async (tx) => {
      for (const role of Object.keys(tokens) as Role[]) {
        await tx.query(
          'INSERT INTO users(id,display_name,phone_normalized,is_admin,can_refund) VALUES($1,$2,$3,$4,$5)',
          [
            ids[role],
            role,
            `+8491111111${Object.keys(tokens).indexOf(role)}`,
            role === 'admin',
            role === 'manager',
          ],
        );
        await tx.query(
          "INSERT INTO auth_sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')",
          [ids[role], hash(tokens[role])],
        );
      }
      for (const [id, code] of [
        [ids.store, 'TEST'],
        [ids.otherStore, 'OTHER'],
      ])
        await tx.query("INSERT INTO stores(id,code,name,address) VALUES($1,$2,$2,'Fake address')", [
          id,
          code,
        ]);
      for (const role of ['picker', 'counter', 'manager'] as const)
        await tx.query('INSERT INTO store_memberships(user_id,store_id,role) VALUES($1,$2,$3)', [
          ids[role],
          ids.store,
          role.toUpperCase(),
        ]);
      await tx.query("INSERT INTO products(id,name) VALUES($1,'Cà rốt')", [ids.product]);
      await tx.query(
        "INSERT INTO skus(id,product_id,code,barcode,name) VALUES($1,$2,'SKU-TEST','BAR-TEST','Cà rốt')",
        [ids.sku, ids.product],
      );
      await tx.query('INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,10000)', [
        ids.store,
        ids.sku,
      ]);
      await tx.query('INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$2,10)', [
        ids.store,
        ids.sku,
      ]);
      await tx.query(
        "INSERT INTO fulfillment_slots(id,store_id,starts_at,ends_at,capacity) VALUES($1,$2,now()+interval '1 day',now()+interval '25 hours',10)",
        [ids.slot, ids.store],
      );
    });
  });
  it('health, envelope, request ID and schema readiness', async () => {
    const r = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
    assert.strictEqual(r.body.data.status, 'ready');
    assert.strictEqual(r.headers['x-request-id'], r.body.meta.requestId);
    const removed = await db.pool.query(
      'DELETE FROM schema_migrations WHERE version=$1 RETURNING version, checksum',
      ['015_order_chat.sql'],
    );
    assert.equal(removed.rowCount, 1);
    try {
      const response = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(503);
      assert.equal(response.body.error.code, 'NOT_READY');
    } finally {
      const { version, checksum } = removed.rows[0];
      await db.pool.query('INSERT INTO schema_migrations(version,checksum) VALUES ($1,$2)', [
        version,
        checksum,
      ]);
    }
  });
  it('allocates two dated lots in expiry order, splits prices, holds the last discounted units and restores them on cancellation', async () => {
    const prefix = '/stores/' + ids.store + '/work/stock/' + ids.sku,
      path = '/cart/products/' + ids.sku + '/lots';
    const date = (days: number) =>
      new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    const receive = (
      code: string,
      days: number,
      quantity: number,
      salePrice: number | null,
      source: string,
    ) =>
      api('manager')
        .post(prefix + '/lots')
        .set('Idempotency-Key', key())
        .send({ code, expiresOn: date(days), quantity, salePrice, source })
        .expect(201);
    const later = (await receive('L30', 8, 20, null, 'RECEIPT')).body.data.skuId;
    const early = (await receive('L25', 3, 5, 6000, 'ON_HAND')).body.data.skuId;
    await api('picker').get(prefix).expect(403);
    await api('manager')
      .put(prefix + '/shelf')
      .send({ zone: 'Sữa', aisle: 'B', bin: '3', expectedVersion: 1 })
      .expect(200);
    const preview = (await api().post(path).send({ storeId: ids.store, quantity: 6 }).expect(201))
      .body.data;
    assert.deepEqual(
      preview.items.map((i: any) => [i.skuId, i.quantity, i.price]),
      [
        [early, 5, 6000],
        [later, 1, 10000],
      ],
    );
    assert.equal(preview.total, 40000);
    const reqKey = key();
    for (let i = 0; i < 2; i++)
      await api()
        .post(path)
        .set('Idempotency-Key', reqKey)
        .send({ storeId: ids.store, quantity: 6, confirmation: preview.confirmation })
        .expect(201);
    const cart = (await api().get('/cart?storeId=' + ids.store)).body.data;
    assert.equal(cart.items.length, 2);
    const quote = (
      await api()
        .post('/checkout/quotes')
        .send({ cartId: cart.id, cartVersion: cart.version, slotId: ids.slot })
        .expect(201)
    ).body.data;
    const placed = (
      await api()
        .post('/orders')
        .set('Idempotency-Key', key())
        .send({
          quoteId: quote.id,
          expectedCartVersion: cart.version,
          paymentMethod: 'PAY_AT_PICKUP',
        })
        .expect(201)
    ).body.data;
    assert.equal(placed.total, 40000);
    assert.equal(placed.amountDueNow, 6000);
    const offer = '/stores/' + ids.store + '/products/' + early;
    assert.equal((await api().get(offer)).body.data.price, 10000);
    const staff = (await api('manager').get('/orders/' + placed.id)).body.data;
    assert.deepEqual(
      staff.items.map((i: any) => [i.lotCode, i.bin]),
      [
        ['L25', '3'],
        ['L30', '3'],
      ],
    );
    await api()
      .post('/orders/' + placed.id + '/cancel')
      .set('Idempotency-Key', key())
      .send({ expectedVersion: placed.version, reason: 'Đổi kế hoạch' })
      .expect(201);
    assert.equal((await api().get(offer)).body.data.price, 6000);
    const activeCart = (await api().get('/cart?storeId=' + ids.store)).body.data;
    const changed = (
      await api()
        .put('/cart/items/' + early)
        .send({ storeId: ids.store, quantity: 1, expectedVersion: activeCart.version })
        .expect(200)
    ).body.data;
    const q = (
      await api()
        .post('/checkout/quotes')
        .send({ cartId: changed.id, cartVersion: changed.version, slotId: ids.slot })
        .expect(201)
    ).body.data;
    const second = (
      await api()
        .post('/orders')
        .set('Idempotency-Key', key())
        .send({ quoteId: q.id, expectedCartVersion: changed.version, paymentMethod: 'ONLINE' })
        .expect(201)
    ).body.data;
    const payment = await sandbox(second);
    await webhook(payment.body, payment.timestamp).expect(200);
    const path2 = '/stores/' + ids.store + '/orders/' + second.id;
    const confirmed = (await api().get('/orders/' + second.id)).body.data;
    const picking = (
      await api('picker')
        .post(path2 + '/claim')
        .set('Idempotency-Key', key())
        .send({ expectedVersion: confirmed.version })
        .expect(201)
    ).body.data;
    const pick = (lotCode: string) =>
      api('picker')
        .put(path2 + '/picking-items/' + picking.items[0].id)
        .set('Idempotency-Key', key())
        .send({
          barcode: 'BAR-TEST',
          lotCode,
          pickedQuantity: 1,
          expectedVersion: picking.version,
        });
    await pick('L30').expect(422);
    const correct = (await pick('L25').expect(200)).body.data;
    await db.pool.query('UPDATE store_skus SET expires_on=current_date-1 WHERE sku_id=$1', [early]);
    const expired = await api('picker')
      .post(path2 + '/ready')
      .set('Idempotency-Key', key())
      .send({ expectedVersion: correct.version })
      .expect(409);
    assert.equal(expired.body.error.code, 'LOT_EXPIRED');
    await db.pool.query('UPDATE store_skus SET active=false WHERE store_id=$1 AND sku_id=$2', [
      ids.store,
      ids.sku,
    ]);
    assert.equal(
      (await one(db.pool, 'SELECT active FROM store_skus WHERE sku_id=$1', [later]))!.active,
      false,
    );
  });
  it('recovers previously suspended lots and merges old subscriptions when upgrading from 017', async () => {
    const tx = await root.connect();
    const sql = (name: string) =>
      readFile(join(__dirname, '../src/database/migrations', name), 'utf8');
    const legacy = schema + '_legacy';
    const good = randomUUID(),
      manual = randomUUID();
    try {
      await tx.query('BEGIN');
      await tx.query('CREATE SCHEMA ' + legacy);
      await tx.query('SET LOCAL search_path TO ' + legacy);
      for (const name of migrationFiles().filter((n) => n < '018')) await tx.query(await sql(name));
      await tx.query("INSERT INTO users(id,display_name) VALUES($1,'Customer')", [ids.customer]);
      await tx.query("INSERT INTO stores(id,code,name,address) VALUES($1,'S','Shop','Address')", [
        ids.store,
      ]);
      await tx.query("INSERT INTO products(id,name) VALUES($1,'Product')", [ids.product]);
      await tx.query(
        "INSERT INTO skus(id,product_id,code,name) SELECT sku,$2,sku::text,'Product' FROM unnest($1::uuid[]) sku",
        [[ids.sku, good, manual], ids.product],
      );
      await tx.query('INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,10000)', [
        ids.store,
        ids.sku,
      ]);
      await tx.query(
        `INSERT INTO store_skus(store_id,sku_id,price,lot_parent_id,lot_code,expires_on,active)
        SELECT $1,sku,10000,$2,sku::text,current_date+5,sku<>$4::uuid FROM unnest($3::uuid[]) sku`,
        [ids.store, ids.sku, [good, manual], manual],
      );
      await tx.query('UPDATE store_skus SET active=false WHERE sku_id=$1', [ids.sku]);
      await tx.query('UPDATE store_skus SET active=true WHERE sku_id=$1', [ids.sku]);
      await tx.query(
        `INSERT INTO audit_logs(action,entity_type,entity_id,details,request_id)
        VALUES ('catalog.product.update','sku',$1,$2,'close'),('catalog.price.update','sku',$3,$4,'manual')`,
        [
          ids.sku,
          { storeId: ids.store, after: { active: false } },
          manual,
          { storeId: ids.store, active: false },
        ],
      );
      await tx.query(
        'INSERT INTO stock_alerts(user_id,store_id,sku_id) SELECT $1,$2,sku FROM unnest($3::uuid[]) sku',
        [ids.customer, ids.store, [ids.sku, good, manual]],
      );
      await tx.query(await sql('018_store_lot_recovery.sql'));
      assert.equal(
        (await one(tx, 'SELECT active FROM store_skus WHERE sku_id=$1', [good]))!.active,
        true,
      );
      assert.equal(
        (await one(tx, 'SELECT active FROM store_skus WHERE sku_id=$1', [manual]))!.active,
        false,
      );
      assert.deepEqual((await tx.query('SELECT sku_id FROM stock_alerts')).rows, [
        { sku_id: ids.sku },
      ]);
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
  });

  it('restores eligible lots when relisting a product and lets managers price hidden stock', async () => {
    const base = '/stores/' + ids.store;
    async function receive(code: string) {
      const res = await api('manager')
        .post(base + '/work/stock/' + ids.sku + '/lots')
        .set('Idempotency-Key', key())
        .send({
          code,
          expiresOn: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
          quantity: 5,
          salePrice: 6000,
          source: 'RECEIPT',
        })
        .expect(201);
      return res.body.data.skuId as string;
    }
    const kept = await receive('ACTIVE'),
      manual = await receive('MANUAL'),
      expired = await receive('EXPIRED');
    async function edit(skuId: string, active: boolean, price = 10000) {
      const inventory = (
        await api('manager')
          .get(base + '/inventory')
          .expect(200)
      ).body.data.items;
      const row = inventory.find((item: any) => item.skuId === skuId);
      return (
        await api('manager')
          .put(base + '/products/' + skuId)
          .set('Idempotency-Key', key())
          .send({ price, active, expectedVersion: row.offerVersion })
          .expect(200)
      ).body.data;
    }
    await edit(manual, false);
    await edit(ids.sku, false);
    await api()
      .get(base + '/products/' + kept)
      .expect(404);
    const changed = await edit(kept, false, 12000);
    assert.equal(changed.price, 12000);
    await db.pool.query('UPDATE store_skus SET expires_on=current_date-1 WHERE sku_id=$1', [
      expired,
    ]);
    await edit(ids.sku, true);
    const offered = (
      await api()
        .get(base + '/products/' + kept)
        .expect(200)
    ).body.data;
    assert.equal(offered.price, 6000);
    assert.equal(offered.originalPrice, 12000);
    await api()
      .get(base + '/products/' + manual)
      .expect(404);
    assert.equal(
      (await one(db.pool, 'SELECT active FROM store_skus WHERE sku_id=$1', [expired]))!.active,
      false,
    );
  });

  it('keeps a checkout quote valid after a shelf move', async () => {
    const payload = await quote();
    await api('manager')
      .put('/stores/' + ids.store + '/work/stock/' + ids.sku + '/shelf')
      .send({ zone: 'Đồ uống', aisle: 'B', bin: '3', expectedVersion: 1 })
      .expect(200);
    await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(201);
  });

  it('pages through all store orders newest first with equal creation timestamps', async () => {
    await db.pool.query(
      `INSERT INTO orders(code,user_id,store_id,slot_id,status,payment_method,subtotal,discount,total,
      payment_plan,deposit_percent,deposit_amount,amount_due_now,remaining_amount,created_at)
      SELECT 'PAGE-'||n,$1,$2,$3,'COMPLETED','ONLINE',0,0,0,'FULL_ONLINE',0,0,0,0,
        now() - ((101-n)/5)*interval '1 minute' FROM generate_series(1,101) n`,
      [ids.customer, ids.store, ids.slot],
    );
    const expected = (
      await db.pool.query(
        'SELECT id FROM orders WHERE store_id=$1 ORDER BY created_at DESC,id DESC',
        [ids.store],
      )
    ).rows.map((r) => r.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: { id: string }[]; nextCursor: string | null } = (
        await api('manager')
          .get(`/stores/${ids.store}/orders?limit=25${cursor ? '&cursor=' + cursor : ''}`)
          .expect(200)
      ).body.data;
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      assert.ok(seen.length <= 101);
    } while (cursor);
    assert.deepEqual(seen, expected);
  });

  it('prioritizes store work, reviews a count once, and carries bag locations and cash into the next shift', async () => {
    const base = '/stores/' + ids.store,
      work = base + '/work';
    const o = await order(),
      path = base + '/orders/' + o.id;
    await db.pool.query(
      "UPDATE fulfillment_slots SET starts_at=now()+interval '30 minutes',ends_at=now()+interval '90 minutes' WHERE id=$1",
      [ids.slot],
    );
    assert.equal(
      (
        await api('manager')
          .get(work + '/queue?group=SOON')
          .expect(200)
      ).body.data.items[0].itemCount,
      1,
    );
    await api()
      .get(work + '/queue')
      .expect(403);
    const picking = (
      await api('picker')
        .post(path + '/claim')
        .set('Idempotency-Key', key())
        .send({ expectedVersion: o.version })
        .expect(201)
    ).body.data;
    const issue = (
      await api('picker')
        .post(path + '/issues')
        .set('Idempotency-Key', key())
        .send({
          expectedVersion: picking.version,
          itemId: picking.items[0].id,
          category: 'DAMAGED',
          quantity: 1,
          counted: 8,
          note: 'Hai hộp bị móp',
        })
        .expect(201)
    ).body.data;
    const report = (
      await api('manager')
        .get(work + '/issues')
        .expect(200)
    ).body.data.items[0];
    assert.equal(report.observed, 10);
    assert.equal(report.counted, 8);
    await api('picker')
      .put(work + '/issues/' + report.id)
      .send({ decision: 'APPROVED', expectedVersion: report.version })
      .expect(403);
    for (let i = 0; i < 2; i++)
      await api('manager')
        .put(work + '/issues/' + report.id)
        .send({ decision: 'APPROVED', expectedVersion: report.version })
        .expect(200);
    assert.equal(
      (await one(db.pool, 'SELECT on_hand FROM inventory_balances WHERE sku_id=$1', [ids.sku]))!
        .on_hand,
      8,
    );
    const picked = (
      await api('picker')
        .put(path + '/picking-items/' + o.items[0].id)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: issue.version, barcode: 'BAR-TEST', pickedQuantity: 1 })
        .expect(200)
    ).body.data;
    const bags = [
      { kind: 'AMBIENT', quantity: 2, location: 'A3' },
      { kind: 'CHILLED', quantity: 1, location: 'M2' },
    ];
    const done = (
      await api('picker')
        .post(path + '/ready')
        .set('Idempotency-Key', key())
        .send({ expectedVersion: picked.version, bags })
        .expect(201)
    ).body.data;
    assert.deepEqual(done.bags, bags);
    assert.equal((await api().get('/orders/' + o.id)).body.data.bags, undefined);
    await api()
      .put('/orders/' + o.id + '/arrival')
      .expect(200);
    assert.deepEqual((await api('counter').get(base + '/pickup/arrivals')).body.data[0].bags, bags);
    await api('counter')
      .post(path + '/collections')
      .set('Idempotency-Key', key())
      .send({
        expectedVersion: done.version,
        method: 'CASH',
        amount: 8500,
        shiftReference: 'Ca sáng',
      })
      .expect(201);
    const shift = work + '/shift',
      before = (await api('manager').get(shift)).body.data;
    assert.equal(before.cash[0].amount, 8500);
    const close = { previousId: null, note: 'Còn túi lạnh ngăn M2' },
      k = key();
    for (let i = 0; i < 2; i++)
      await api('counter').post(shift).set('Idempotency-Key', k).send(close).expect(201);
    await api('counter').post(shift).set('Idempotency-Key', key()).send(close).expect(409);
    const next = (await api('counter').get(shift)).body.data;
    assert.equal(next.cash.length, 0);
    assert.deepEqual(next.latest.summary.orders[0].bags, bags);
    assert.equal(next.latest.summary.cash[0].amount, 8500);
  });
  it('requires authentication and rejects invalid DTO fields', async () => {
    await request(app.getHttpServer()).get('/api/v1/orders').expect(401);
    await api().post('/orders').send({ quoteId: 'bad', total: 1 }).expect(400);
  });
  it('prices store discounts consistently, keeps historical prices and rejects an expired sale quote', async () => {
    const category = (
      await api('manager')
        .post(`/stores/${ids.store}/catalog/categories`)
        .set('Idempotency-Key', key())
        .send({ name: 'Giảm trực tiếp' })
        .expect(201)
    ).body.data;
    const product = (
      await api('manager')
        .post(`/stores/${ids.store}/catalog/products`)
        .set('Idempotency-Key', key())
        .send({
          name: 'Sữa gần hạn',
          categoryId: category.id,
          sku: { code: 'SALE-MILK', name: 'Sữa gần hạn', unit: 'box' },
          price: 35000,
          initialStock: 10,
        })
        .expect(201)
    ).body.data;
    const path = `/stores/${ids.store}/catalog/products/${product.skuId}`;
    const body = {
      name: product.name,
      description: '',
      categoryId: category.id,
      sku: { code: product.code, name: product.name, barcode: null, unit: 'box' },
      price: 35000,
      active: true,
      expiresOn: null,
      expectedVersion: 1,
      discount: {
        price: 25000,
        startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(Date.now() + 86400000).toISOString(),
      },
    };
    await api('picker').patch(path).set('Idempotency-Key', key()).send(body).expect(403);
    await api('manager')
      .patch(path)
      .set('Idempotency-Key', key())
      .send({ ...body, discount: { ...body.discount, price: 35000 } })
      .expect(422);
    await api('manager').patch(path).set('Idempotency-Key', key()).send(body).expect(200);
    const salePath = `/api/v1/stores/${ids.store}/products?discountedOnly=true&limit=1`;
    const sales = (await request(app.getHttpServer()).get(salePath).expect(200)).body.data;
    assert.equal(sales.nextCursor, null);
    assert.equal(sales.items.length, 1);
    const offer = sales.items[0];
    assert.equal(offer.id, product.skuId);
    assert.equal(offer.price, 25000);
    assert.equal(offer.originalPrice, 35000);
    const global = (await api().get('/products?q=SALE-MILK').expect(200)).body.data.items[0];
    assert.equal(global.price, 25000);
    assert.equal(global.originalPrice, 35000);
    await api().put(`/me/favorites/${ids.store}/${product.skuId}`).expect(200);
    assert.equal((await api().get('/me/favorites').expect(200)).body.data[0].price, 25000);
    let cart = (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
    cart = (
      await api()
        .put(`/cart/items/${product.skuId}`)
        .send({ storeId: ids.store, expectedVersion: cart.version, quantity: 2 })
        .expect(200)
    ).body.data;
    assert.equal(cart.items[0].price, 25000);
    assert.equal(cart.items[0].originalPrice, 35000);
    await db.pool.query(
      "INSERT INTO vouchers(code,discount_type,value,quota,valid_from,valid_until) VALUES('SALEPLUS','PERCENT',10,10,now()-interval '1 day',now()+interval '1 day')",
    );
    const preview = (
      await api().get(`/cart/vouchers?storeId=${ids.store}&code=SALEPLUS`).expect(200)
    ).body.data;
    assert.equal(preview.subtotal, 50000);
    assert.equal(preview.items[0].discountAmount, 5000);
    const q = (
      await api()
        .post('/checkout/quotes')
        .send({
          cartId: cart.id,
          cartVersion: cart.version,
          slotId: ids.slot,
          voucherCode: 'SALEPLUS',
        })
        .expect(201)
    ).body.data;
    const payload = {
      quoteId: q.id,
      paymentMethod: 'PAY_AT_PICKUP',
      expectedCartVersion: cart.version,
    };
    const created = (
      await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(201)
    ).body.data;
    assert.equal(created.total, 45000);
    assert.equal(created.amountDueNow, 6750);
    assert.equal(created.items[0].unitPrice, 25000);
    assert.equal(created.items[0].originalUnitPrice, 35000);
    cart = (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
    cart = (
      await api()
        .put(`/cart/items/${product.skuId}`)
        .send({ storeId: ids.store, expectedVersion: cart.version, quantity: 1 })
        .expect(200)
    ).body.data;
    const stale = (
      await api()
        .post('/checkout/quotes')
        .send({ cartId: cart.id, cartVersion: cart.version, slotId: ids.slot })
        .expect(201)
    ).body.data;
    await db.pool.query(
      "UPDATE store_skus SET sale_starts_at=now()-interval '2 hours',sale_ends_at=now()-interval '1 hour' WHERE store_id=$1 AND sku_id=$2",
      [ids.store, product.skuId],
    );
    assert.deepEqual(
      (await request(app.getHttpServer()).get(salePath).expect(200)).body.data.items,
      [],
    );
    await api()
      .post('/orders')
      .set('Idempotency-Key', key())
      .send({ quoteId: stale.id, paymentMethod: 'ONLINE', expectedCartVersion: cart.version })
      .expect(409);
    assert.equal(
      (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data.items[0].price,
      35000,
    );
    assert.equal(
      (await api().get(`/orders/${created.id}`).expect(200)).body.data.items[0].unitPrice,
      25000,
    );
    await api('manager')
      .patch(path)
      .set('Idempotency-Key', key())
      .send({ ...body, expectedVersion: 2, discount: null })
      .expect(200);
    assert.equal(
      (
        await api('manager').get(`/stores/${ids.store}/catalog/products?limit=100`).expect(200)
      ).body.data.items.find((p: any) => p.skuId === product.skuId).salePrice,
      null,
    );
  });
  it('manages store vouchers with scope, replay protection and pause before checkout', async () => {
    const path = `/stores/${ids.store}/promotions`;
    const payload = {
      code: 'RAUXANH10',
      discountType: 'PERCENT',
      value: 10,
      minTotal: 200000,
      maxDiscount: 30000,
      quota: 100,
      validFrom: new Date(Date.now() - 60000).toISOString(),
      validUntil: new Date(Date.now() + 86400000).toISOString(),
    };
    await api('picker').post(path).set('Idempotency-Key', key()).send(payload).expect(403);
    await api('manager')
      .post(`/stores/${ids.otherStore}/promotions`)
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(403);
    const replay = key();
    const voucher = (
      await api('manager').post(path).set('Idempotency-Key', replay).send(payload).expect(201)
    ).body.data;
    assert.equal(
      (await api('manager').post(path).set('Idempotency-Key', replay).send(payload).expect(201))
        .body.data.id,
      voucher.id,
    );
    await api('manager')
      .post(path)
      .set('Idempotency-Key', key())
      .send({ ...payload, code: 'BAD', value: 101 })
      .expect(400);
    await api('customer').get(path).expect(403);
    assert.equal((await api('manager').get(path).expect(200)).body.data.items.length, 1);
    await db.pool.query('UPDATE store_skus SET price=250000 WHERE sku_id=$1', [ids.sku]);
    const q = await quote('customer', payload.code);
    const lookup = `/cart/vouchers?storeId=${ids.store}`;
    await request(app.getHttpServer()).get(`/api/v1/stores/${ids.store}/vouchers`).expect(404);
    await request(app.getHttpServer()).get(`/api/v1${lookup}&code=${payload.code}`).expect(401);
    await api().get(lookup).expect(400);
    const miss = (await api().get(`${lookup}&code=RAUXANH`).expect(200)).body.data;
    assert.deepEqual(miss.items, []);
    assert.equal('recommended' in miss, false);
    assert.deepEqual(
      (await api().get(`/cart/vouchers?storeId=${ids.otherStore}&code=${payload.code}`).expect(200))
        .body.data.items,
      [],
    );
    const preview = (await api().get(`${lookup}&code=${payload.code}`).expect(200)).body.data;
    assert.equal(preview.items[0].code, payload.code);
    assert.equal(preview.items[0].discountAmount, 25000);
    assert.equal(
      (await api('other').get(`${lookup}&code=${payload.code}`).expect(200)).body.data.subtotal,
      0,
    );
    await api('manager')
      .patch(`${path}/${voucher.id}`)
      .set('Idempotency-Key', key())
      .send({ active: false, expectedVersion: 1 })
      .expect(200);
    await api().post('/orders').set('Idempotency-Key', key()).send(q).expect(422);
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS count FROM orders'))!.count, 0);
    assert.equal(
      (await api().get(`/cart/vouchers?storeId=${ids.store}&code=rauxanh10`).expect(200)).body.data
        .items[0].reason,
      'PAUSED',
    );
    await api('manager')
      .patch(`${path}/${voucher.id}`)
      .set('Idempotency-Key', key())
      .send({ active: true, expectedVersion: 1 })
      .expect(409);
  });
  it('previews a private code minimum spend, snapshots discounted deposit and releases quota on expiry', async () => {
    const path = `/stores/${ids.store}/promotions`;
    const payload = {
      code: 'RAUXANH10',
      discountType: 'PERCENT',
      value: 10,
      minTotal: 200000,
      maxDiscount: 30000,
      quota: 1,
      validFrom: new Date(Date.now() - 60000).toISOString(),
      validUntil: new Date(Date.now() + 86400000).toISOString(),
    };
    await api('manager').post(path).set('Idempotency-Key', key()).send(payload).expect(201);
    await quote();
    await db.pool.query('UPDATE store_skus SET price=180000 WHERE sku_id=$1', [ids.sku]);
    const low = (
      await api().get(`/cart/vouchers?storeId=${ids.store}&code=${payload.code}`).expect(200)
    ).body.data;
    assert.equal(low.items[0].missingAmount, 20000);
    assert.equal(low.items[0].eligible, false);
    await db.pool.query('UPDATE store_skus SET price=250000 WHERE sku_id=$1', [ids.sku]);
    const q = await quote('customer', payload.code);
    const created = (await api().post('/orders').set('Idempotency-Key', key()).send(q).expect(201))
      .body.data;
    assert.equal(created.voucherCode, payload.code);
    assert.equal(created.discount, 25000);
    assert.equal(created.total, 225000);
    assert.equal(created.amountDueNow, 33750);
    assert.equal(created.remainingAmount, 191250);
    assert.equal(
      (
        await api('other')
          .get(`/cart/vouchers?storeId=${ids.store}&code=${payload.code}`)
          .expect(200)
      ).body.data.items[0].reason,
      'EXHAUSTED',
    );
    await db.pool.query("UPDATE orders SET expires_at=now()-interval '1 second' WHERE id=$1", [
      created.id,
    ]);
    await app.get(JobsService).expire();
    await app.get(JobsService).expire();
    assert.equal((await one(db.pool, 'SELECT allocated_count FROM vouchers'))!.allocated_count, 0);
    assert.equal(
      (await one(db.pool, 'SELECT status FROM voucher_redemptions'))!.status,
      'RELEASED',
    );
  });
  it('updates the authenticated profile while preserving roles and contact uniqueness', async () => {
    await request(app.getHttpServer())
      .patch('/api/v1/me')
      .send({ displayName: 'Anonymous' })
      .expect(401);
    const updated = (
      await request(app.getHttpServer())
        .patch('/api/v1/me')
        .auth(tokens.customer, { type: 'bearer' })
        .send({
          displayName: 'Nguyễn An',
          phone: '0901234567',
          email: 'AN@example.test',
        })
        .expect(200)
    ).body.data;
    assert.strictEqual(updated.displayName, 'Nguyễn An');
    assert.strictEqual(updated.phoneNormalized, '+84901234567');
    assert.strictEqual(updated.emailNormalized, 'an@example.test');
    assert.strictEqual(updated.accountType, 'USER');
    assert.deepStrictEqual(updated.memberships, []);
    assert.deepStrictEqual(updated.ownedStores, []);
    assert.strictEqual(updated.avatarUrl, null);

    const duplicate = await request(app.getHttpServer())
      .patch('/api/v1/me')
      .auth(tokens.customer, { type: 'bearer' })
      .send({ phone: '+84911111111' })
      .expect(409);
    assert.strictEqual(duplicate.body.error.code, 'PROFILE_CONTACT_EXISTS');
    await request(app.getHttpServer())
      .patch('/api/v1/me')
      .auth(tokens.customer, { type: 'bearer' })
      .send({ phone: null, email: null })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/api/v1/me')
      .auth(tokens.customer, { type: 'bearer' })
      .send({ displayName: 'Still An', isAdmin: true })
      .expect(400);
    const stored = await one(
      db.pool,
      'SELECT display_name,phone_normalized,email_normalized,is_admin FROM users WHERE id=$1',
      [ids.customer],
    );
    assert.deepStrictEqual(stored, {
      display_name: 'Nguyễn An',
      phone_normalized: '+84901234567',
      email_normalized: 'an@example.test',
      is_admin: false,
    });
  });
  it('uploads, replaces and removes the authenticated avatar', async () => {
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
    ]);
    const first = (
      await request(app.getHttpServer())
        .post('/api/v1/me/avatar')
        .auth(tokens.customer, { type: 'bearer' })
        .attach('avatar', png, { filename: 'avatar.png', contentType: 'image/png' })
        .expect(201)
    ).body.data;
    assert.match(first.avatarUrl, /^\/api\/v1\/media\/avatars\/[0-9a-f-]+\.png$/);
    assert.strictEqual(first.accountType, 'USER');
    await request(app.getHttpServer())
      .get(first.avatarUrl)
      .expect('Content-Type', /image\/png/)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/me/avatar')
      .auth(tokens.customer, { type: 'bearer' })
      .attach('avatar', Buffer.from('not-an-image'), {
        filename: 'spoofed.png',
        contentType: 'image/png',
      })
      .expect(422);
    await request(app.getHttpServer())
      .post('/api/v1/me/avatar')
      .auth(tokens.customer, { type: 'bearer' })
      .expect(400);

    const webp = Buffer.from('RIFF\u0004\u0000\u0000\u0000WEBP', 'binary');
    const replacement = (
      await request(app.getHttpServer())
        .post('/api/v1/me/avatar')
        .auth(tokens.customer, { type: 'bearer' })
        .attach('avatar', webp, { filename: 'avatar.webp', contentType: 'image/webp' })
        .expect(201)
    ).body.data;
    assert.match(replacement.avatarUrl, /\.webp$/);
    await request(app.getHttpServer()).get(first.avatarUrl).expect(404);
    await request(app.getHttpServer()).get(replacement.avatarUrl).expect(200);
    assert.strictEqual((await readdir(join(uploadRoot, 'avatars'))).length, 1);

    const removed = (
      await request(app.getHttpServer())
        .delete('/api/v1/me/avatar')
        .auth(tokens.customer, { type: 'bearer' })
        .expect(200)
    ).body.data;
    assert.strictEqual(removed.avatarUrl, null);
    await request(app.getHttpServer()).get(replacement.avatarUrl).expect(404);
    assert.strictEqual((await readdir(join(uploadRoot, 'avatars'))).length, 0);
    await request(app.getHttpServer())
      .delete('/api/v1/me/avatar')
      .auth(tokens.customer, { type: 'bearer' })
      .expect(200);
    const actions = (
      await db.pool.query(
        "SELECT action FROM audit_logs WHERE actor_id=$1 AND action LIKE 'profile.%' ORDER BY action",
        [ids.customer],
      )
    ).rows.map((row) => row.action);
    assert.deepStrictEqual(actions, [
      'profile.avatar.remove',
      'profile.avatar.upload',
      'profile.avatar.upload',
    ]);
  });
  it('OTP is one-time, attempts persist and session can be revoked', async () => {
    await db.pool.query(
      "INSERT INTO users(phone_normalized,display_name) VALUES('+84999999999','OTP')",
    );
    const challenge = (
      await request(app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone: '+84999999999' })
        .expect(202)
    ).body.data;
    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ challengeId: challenge.challengeId, code: '000000' })
      .expect(401);
    assert.strictEqual(
      (await one(db.pool, 'SELECT attempts FROM otp_challenges WHERE id=$1', [
        challenge.challengeId,
      ]))!.attempts,
      1,
    );
    const session = (
      await request(app.getHttpServer())
        .post('/api/v1/auth/otp/verify')
        .send({ challengeId: challenge.challengeId, code: challenge.localCode })
        .expect(200)
    ).body.data;
    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/verify')
      .send({ challengeId: challenge.challengeId, code: challenge.localCode })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .auth(session.accessToken, { type: 'bearer' })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .auth(session.accessToken, { type: 'bearer' })
      .expect(401);
  });
  it('rejects unknown phones without issuing a local login OTP and persists the rate limit', async () => {
    for (let i = 0; i < 3; i++)
      await request(app.getHttpServer())
        .post('/api/v1/auth/otp/request')
        .send({ phone: '+84988888888' })
        .expect(404)
        .expect((r) => assert.equal(r.body.error.code, 'ACCOUNT_NOT_REGISTERED'));
    await request(app.getHttpServer())
      .post('/api/v1/auth/otp/request')
      .send({ phone: '+84988888888' })
      .expect(429);
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM otp_challenges'))!.n, 0);
  });
  it('finds stores by name or address, opens them beyond the first page, and pages nearby results', async () => {
    const storeId = (index: number) => `00000000-1111-4000-a000-${String(index).padStart(12, '0')}`;
    await db.pool.query(
      `INSERT INTO stores(id,code,name,address,latitude,longitude,status)
       SELECT ('00000000-1111-4000-a000-'||lpad(n::text,12,'0'))::uuid,
       'PICKUP-'||n, 'Điểm nhận '||n, 'Hà Đông, Hà Nội',
       CASE WHEN n<>104 THEN 21.0 END,
       CASE WHEN n<>104 THEN 105.8 + CASE WHEN n>=101 THEN 0 ELSE n/10000.0 END END,
       CASE WHEN n=103 THEN 'PAUSED' ELSE 'ACTIVE' END
       FROM generate_series(1,104) n`,
    );
    const get = (path: string) => request(app.getHttpServer()).get(`/api/v1/stores${path}`);
    const page = (await get('?q=ha%20dong&limit=10').expect(200)).body.data;
    assert.strictEqual(page.items.length, 10);
    assert.strictEqual(page.nextCursor, storeId(10));
    const next = (await get(`?q=ha%20dong&limit=10&cursor=${page.nextCursor}`).expect(200)).body
      .data;
    assert.strictEqual(next.items[0].id, storeId(11));
    assert.strictEqual((await get('/' + storeId(102)).expect(200)).body.data.id, storeId(102));
    await get('/' + storeId(103)).expect(404);
    const nameSearch = (await get('?q=diem%20nhan%20102').expect(200)).body.data;
    assert.deepStrictEqual(
      nameSearch.items.map((store: { id: string }) => store.id),
      [storeId(102)],
    );
    const nearbyPath = '?lat=21&lng=105.8&q=ha%20dong&limit=1';
    const nearby = (await get(nearbyPath).expect(200)).body.data;
    assert.strictEqual(nearby.items[0].id, storeId(101));
    assert.strictEqual(nearby.items[0].distanceMeters, 0);
    const secondNearby = (
      await get(`${nearbyPath}&cursor=${encodeURIComponent(nearby.nextCursor)}`).expect(200)
    ).body.data;
    assert.strictEqual(secondNearby.items[0].id, storeId(102));
    const thirdNearby = (
      await get(`${nearbyPath}&cursor=${encodeURIComponent(secondNearby.nextCursor)}`).expect(200)
    ).body.data;
    assert.strictEqual(thirdNearby.items[0].id, storeId(1));
    assert.ok(thirdNearby.items[0].distanceMeters > 0);
    await get('?lat=21').expect(400);
    await get('?lat=91&lng=105').expect(400);
    await get(`?lat=21&lng=105&cursor=${page.nextCursor}`).expect(400);
  });
  it('keeps favorite offers private, distinct by store, and removable after delisting', async () => {
    await db.pool.query('INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,12500)', [
      ids.otherStore,
      ids.sku,
    ]);
    const list = '/me/favorites';
    const first = `${list}/${ids.store}/${ids.sku}`;
    const second = `${list}/${ids.otherStore}/${ids.sku}`;
    await request(app.getHttpServer()).get(`/api/v1${list}`).expect(401);
    await api('manager').put(first).expect(403);
    await api().put(`${list}/${ids.store}/${randomUUID()}`).expect(404);
    await api().put(first).expect(200);
    await api().put(first).expect(200);
    await api().put(second).expect(200);
    assert.deepStrictEqual((await api('other').get(list).expect(200)).body.data, []);
    await request(app.getHttpServer())
      .delete(`/api/v1${first}`)
      .auth(tokens.other, { type: 'bearer' })
      .expect(200);

    const saved = (await api().get(list).expect('Cache-Control', 'private, no-store').expect(200))
      .body.data;
    assert.strictEqual(saved.length, 2);
    assert.strictEqual(saved.find((item: any) => item.store.id === ids.otherStore).price, 12500);
    await db.pool.query('UPDATE store_skus SET active=false WHERE store_id=$1', [ids.store]);
    const afterPause = (await api().get(list).expect(200)).body.data;
    assert.strictEqual(afterPause.find((item: any) => item.store.id === ids.store).sellable, false);
    for (let attempt = 0; attempt < 2; attempt++) {
      await request(app.getHttpServer())
        .delete(`/api/v1${first}`)
        .auth(tokens.customer, { type: 'bearer' })
        .expect(200);
    }
    assert.deepStrictEqual(
      (await api().get(list).expect(200)).body.data.map((item: any) => item.store.id),
      [ids.otherStore],
    );
  });
  it('returns store-scoped products and accent-insensitive search', async () => {
    const r = await request(app.getHttpServer())
      .get(`/api/v1/stores/${ids.store}/products?q=ca%20rot`)
      .expect(200);
    assert.strictEqual(r.body.data.items.length, 1);
    const other = await request(app.getHttpServer())
      .get(`/api/v1/stores/${ids.otherStore}/products`)
      .expect(200);
    assert.strictEqual(other.body.data.items.length, 0);
  });
  it('discovers store offers globally with metadata and lossless composite pagination', async () => {
    await db.tx(async (tx) => {
      await tx.query(`UPDATE stores SET name=$2,address=$3,latitude=$4,longitude=$5 WHERE id=$1`, [
        ids.store,
        'ShopGo Trung tâm',
        '10 Đường A',
        10.7769,
        106.7009,
      ]);
      await tx.query(`UPDATE stores SET name=$2,address=$3,latitude=$4,longitude=$5 WHERE id=$1`, [
        ids.otherStore,
        'ShopGo Ven sông',
        '20 Đường B',
        10.8,
        106.71,
      ]);
      await tx.query('INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,12500)', [
        ids.otherStore,
        ids.sku,
      ]);
      await tx.query('INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$2,4)', [
        ids.otherStore,
        ids.sku,
      ]);
      await tx.query("UPDATE products SET description='Rau củ tươi từ Đà Lạt' WHERE id=$1", [
        ids.product,
      ]);
    });

    const offers: any[] = [];
    let cursor: string | null = null;
    do {
      const response: any = await request(app.getHttpServer())
        .get(`/api/v1/products?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
        .expect(200);
      offers.push(...response.body.data.items);
      cursor = response.body.data.nextCursor;
    } while (cursor);

    assert.strictEqual(offers.length, 2);
    assert.strictEqual(new Set(offers.map((offer) => `${offer.store.id}:${offer.id}`)).size, 2);
    assert.ok(offers.every((offer) => offer.id === ids.sku));
    const byStore = new Map(offers.map((offer) => [offer.store.id, offer]));
    assert.strictEqual(byStore.get(ids.store).price, 10000);
    assert.strictEqual(byStore.get(ids.store).available, 10);
    assert.deepStrictEqual(byStore.get(ids.store).store, {
      id: ids.store,
      code: 'TEST',
      name: 'ShopGo Trung tâm',
      address: '10 Đường A',
      latitude: 10.7769,
      longitude: 106.7009,
    });
    assert.strictEqual(byStore.get(ids.otherStore).price, 12500);
    assert.strictEqual(byStore.get(ids.otherStore).available, 4);
    assert.deepStrictEqual(byStore.get(ids.otherStore).store, {
      id: ids.otherStore,
      code: 'OTHER',
      name: 'ShopGo Ven sông',
      address: '20 Đường B',
      latitude: 10.8,
      longitude: 106.71,
    });
    const descriptionSearch = await request(app.getHttpServer())
      .get('/api/v1/products?q=rau%20cu%20tuoi')
      .expect(200);
    assert.strictEqual(descriptionSearch.body.data.items.length, 2);
    const storeNameSearch = await request(app.getHttpServer())
      .get('/api/v1/products?q=ven%20song')
      .expect(200);
    assert.strictEqual(storeNameSearch.body.data.items.length, 1);
    assert.strictEqual(storeNameSearch.body.data.items[0].store.id, ids.otherStore);
  });
  it('checkout reserves, snapshots and consumes quote once', async () => {
    const payload = await quote(),
      k = key();
    const first = await api().post('/orders').set('Idempotency-Key', k).send(payload).expect(201);
    const retry = await api().post('/orders').set('Idempotency-Key', k).send(payload).expect(201);
    assert.strictEqual(retry.body.data.id, first.body.data.id);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      1,
    );
    await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(409);
    await api()
      .post('/orders')
      .set('Idempotency-Key', k)
      .send({ ...payload, paymentMethod: 'ONLINE' })
      .expect(409);
  });
  it('keeps an arrival in queue once until handover and reorders selected quantities at current prices', async () => {
    const o = await ready();
    const arrivals = `/stores/${ids.store}/pickup/arrivals`,
      arrival = `/orders/${o.id}/arrival`,
      reorder = `/orders/${o.id}/reorder`;
    await api('other').put(arrival).expect(404);
    await api().get(arrivals).expect(403);
    await api().get(reorder).expect(409);
    const first = (await api().put(arrival).expect(200)).body.data;
    assert.equal((await api().put(arrival).expect(200)).body.data.arrivedAt, first.arrivedAt);
    assert.deepEqual(
      (await api('counter').get(arrivals).expect(200)).body.data.map((r: any) => r.id),
      [o.id],
    );
    const token = (await api().get(`/orders/${o.id}/pickup-token`)).body.data.token;
    const collected = (
      await api('counter')
        .post(`/stores/${ids.store}/orders/${o.id}/collections`)
        .set('Idempotency-Key', key())
        .send({
          amount: o.amountRemaining,
          method: 'CASH',
          shiftReference: 'ARRIVAL',
          expectedVersion: o.version,
        })
        .expect(201)
    ).body.data;
    await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/handover`)
      .set('Idempotency-Key', key())
      .send({ token, expectedVersion: collected.version })
      .expect(201);
    assert.equal((await api('counter').get(arrivals)).body.data.length, 0);
    await api().put(arrival).expect(409);
    await db.pool.query('UPDATE store_skus SET price=11000 WHERE store_id=$1', [ids.store]);
    const preview = (await api().get(reorder).expect(200)).body.data;
    assert.equal(preview.items[0].oldAmount, 10000);
    assert.equal(preview.items[0].price, 11000);
    const b = {
      cartId: preview.cartId,
      cartVersion: preview.cartVersion,
      items: [{ skuId: ids.sku, price: 11000, quantity: 1 }],
    };
    await api('other').get(reorder).expect(404);
    await api()
      .post(reorder)
      .set('Idempotency-Key', key())
      .send({ ...b, items: [{ ...b.items[0], price: 10000 }] })
      .expect(409);
    const k = key();
    for (let i = 0; i < 2; i++)
      await api().post(reorder).set('Idempotency-Key', k).send(b).expect(201);
    assert.equal((await api().get(`/cart?storeId=${ids.store}`)).body.data.items[0].quantity, 1);
    // The original SKU is depleted. Both the alert and buy-again must resolve the new lot.
    await db.pool.query('UPDATE inventory_balances SET on_hand=0 WHERE sku_id=$1', [ids.sku]);
    const alert = `/stores/${ids.store}/products/${ids.sku}/stock-alert`;
    await api().put(alert).expect(200);
    const lot = (
      await api('manager')
        .post(`/stores/${ids.store}/work/stock/${ids.sku}/lots`)
        .set('Idempotency-Key', key())
        .send({
          code: 'FRESH',
          expiresOn: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10),
          quantity: 5,
          salePrice: 8000,
          source: 'RECEIPT',
        })
        .expect(201)
    ).body.data.skuId;
    assert.equal((await api().get(alert).expect(200)).body.data.availableSkuId, lot);
    await Promise.all([app.get(JobsService).dispatch(), app.get(JobsService).dispatch()]);
    const notifications = (await api().get('/notifications').expect(200)).body.data.items.filter(
      (n: any) => n.payload.type === 'stock.available',
    );
    assert.deepEqual(
      notifications.map((n: any) => [n.payload.storeId, n.payload.skuId]),
      [[ids.store, lot]],
    );
    const fresh = (await api().get(reorder).expect(200)).body.data;
    assert.deepEqual(
      fresh.items.map((i: any) => [i.familyId, i.skuId, i.canAdd, i.price]),
      [[ids.sku, lot, 1, 8000]],
    );
    await api()
      .post(reorder)
      .set('Idempotency-Key', key())
      .send({
        cartId: fresh.cartId,
        cartVersion: fresh.cartVersion,
        items: [{ skuId: lot, quantity: 1, price: 8000 }],
      })
      .expect(201);
    assert.ok(
      (await api().get(`/cart?storeId=${ids.store}`)).body.data.items.some(
        (i: any) => i.skuId === lot && i.quantity === 1,
      ),
    );
  });
  it('lists use-soon discounts and delivers one store-specific in-app restock alert', async () => {
    const shelf = `/stores/${ids.store}/products?useSoon=true`,
      alert = `/stores/${ids.store}/products/${ids.sku}/stock-alert`;
    assert.equal((await api().get(shelf)).body.data.items.length, 0);
    await db.pool.query(
      "UPDATE store_skus SET expires_on=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+7,sale_price=8000,sale_starts_at=now()-interval '1 day',sale_ends_at=now()+interval '1 day'",
    );
    assert.equal((await api().get(shelf)).body.data.items[0].price, 8000);
    await api().put(alert).expect(409);
    await db.pool.query('UPDATE inventory_balances SET on_hand=0');
    await api('manager').put(alert).expect(403);
    await api().put(alert).expect(200);
    await api().put(alert).expect(200);
    assert.equal(
      (await api('manager').get(`/stores/${ids.store}/inventory`)).body.data.items[0]
        .waitingCustomers,
      1,
    );
    assert.equal((await api().get(shelf)).body.data.items.length, 0);
    await db.pool.query('UPDATE inventory_balances SET on_hand=1');
    await Promise.all([app.get(JobsService).dispatch(), app.get(JobsService).dispatch()]);
    assert.equal((await api().get(alert)).body.data.subscribed, false);
    const notices = (await api().get('/notifications')).body.data.items;
    assert.equal(notices.length, 1);
    assert.equal(notices[0].payload.skuId, ids.sku);
    assert.equal(notices[0].payload.storeId, ids.store);
    assert.equal(
      (await api().get('/notifications?category=updates')).body.data.items[0].id,
      notices[0].id,
    );
    assert.deepEqual((await api().get('/notifications?category=tracking')).body.data.items, []);
    assert.equal((await api('other').get('/notifications')).body.data.items.length, 0);
  });
  it('keeps the original item and reservations when a customer declines or the picker withdraws a suggestion', async () => {
    const alternative = key();
    await db.pool.query(
      "INSERT INTO skus(id,product_id,name,code) VALUES($1,$2,'Món khác','OPTION')",
      [alternative, ids.product],
    );
    await db.pool.query('INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,12500)', [
      ids.store,
      alternative,
    ]);
    await db.pool.query('INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$2,2)', [
      ids.store,
      alternative,
    ]);
    const payload = await quote();
    const created = (
      await api()
        .post('/orders')
        .set('Idempotency-Key', key())
        .send({ ...payload, substitutionSkuIds: [ids.sku] })
        .expect(201)
    ).body.data;
    const paid = await sandbox(created);
    await webhook(paid.body, paid.timestamp).expect(200);
    const path = `/stores/${ids.store}/orders/${created.id}`;
    const fetchOrder = async () => (await api().get(`/orders/${created.id}`).expect(200)).body.data;
    const confirmed = await fetchOrder();
    await api('picker')
      .post(path + '/claim')
      .set('Idempotency-Key', key())
      .send({ expectedVersion: confirmed.version })
      .expect(201);
    for (const decision of ['DECLINED', 'WITHDRAWN'] as const) {
      const before = await fetchOrder();
      const proposal = (
        await api('picker')
          .post(path + '/substitutions')
          .set('Idempotency-Key', key())
          .send({
            itemId: created.items[0].id,
            skuId: alternative,
            quantity: 1,
            expectedVersion: before.version,
          })
          .expect(201)
      ).body.data;
      const pending = await fetchOrder();
      await api('picker')
        .put(path + '/picking-items/' + created.items[0].id)
        .set('Idempotency-Key', key())
        .send({
          barcode: 'BAR-TEST',
          pickedQuantity: 1,
          expectedVersion: pending.version,
        })
        .expect(409);
      const customerDecision = `/orders/${created.id}/substitutions/${proposal.id}`;
      if (decision === 'DECLINED') await api().put(customerDecision).send({ decision }).expect(200);
      else
        await api('picker')
          .put(path + '/substitutions/' + proposal.id + '/withdraw')
          .expect(200);
      await api().put(customerDecision).send({ decision: 'ACCEPTED' }).expect(409);
      const after = await fetchOrder();
      assert.equal(after.total, confirmed.total);
      assert.equal(after.items[0].skuId, ids.sku);
      assert.equal(after.refunds.length, 0);
      assert.equal(after.substitutions.at(-1).status, decision);
      assert.equal(
        (await one(db.pool, 'SELECT reserved FROM inventory_balances WHERE sku_id=$1', [
          alternative,
        ]))!.reserved,
        0,
      );
    }
    const unmodified = await order('other');
    const otherPath = `/stores/${ids.store}/orders/${unmodified.id}`;
    const picking = (
      await api('picker')
        .post(otherPath + '/claim')
        .set('Idempotency-Key', key())
        .send({ expectedVersion: unmodified.version })
        .expect(201)
    ).body.data;
    const denied = await api('picker')
      .post(otherPath + '/substitutions')
      .set('Idempotency-Key', key())
      .send({
        itemId: picking.items[0].id,
        skuId: alternative,
        quantity: 1,
        expectedVersion: picking.version,
      })
      .expect(409);
    assert.equal(denied.body.error.code, 'SUBSTITUTION_NOT_ALLOWED');
  });
  for (const [method, newPrice] of [
    ['ONLINE', 3000],
    ['ONLINE', 7000],
    ['PAY_AT_PICKUP', 7000],
  ] as const) {
    it(`applies consent, inventory and settlement for a replacement at ${newPrice} with ${method}`, async () => {
      const sku = key();
      await db.pool.query(
        "INSERT INTO skus(id,product_id,name,code) VALUES($1,$2,'Món thay thế','REPL')",
        [sku, ids.product],
      );
      await db.pool.query('INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,$3)', [
        ids.store,
        sku,
        newPrice,
      ]);
      await db.pool.query(
        'INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$2,5)',
        [ids.store, sku],
      );
      const payload = await quote();
      const o = (
        await api()
          .post('/orders')
          .set('Idempotency-Key', key())
          .send({ ...payload, paymentMethod: method, substitutionSkuIds: [ids.sku] })
          .expect(201)
      ).body.data;
      const paid = await sandbox(o);
      await webhook(paid.body, paid.timestamp).expect(200);
      const confirmed = (await api().get(`/orders/${o.id}`)).body.data;
      const path = `/stores/${ids.store}/orders/${o.id}`;
      const picking = (
        await api('picker')
          .post(path + '/claim')
          .set('Idempotency-Key', key())
          .send({ expectedVersion: confirmed.version })
          .expect(201)
      ).body.data;
      const proposed = (
        await api('picker')
          .post(path + '/substitutions')
          .set('Idempotency-Key', key())
          .send({
            itemId: o.items[0].id,
            skuId: sku,
            quantity: 2,
            expectedVersion: picking.version,
          })
          .expect(201)
      ).body.data;
      const decision = `/orders/${o.id}/substitutions/${proposed.id}`;
      await api('other').put(decision).send({ decision: 'ACCEPTED' }).expect(404);
      await db.pool.query('UPDATE inventory_balances SET on_hand=1 WHERE sku_id=$1', [sku]);
      await api().put(decision).send({ decision: 'ACCEPTED' }).expect(409);
      await db.pool.query('UPDATE inventory_balances SET on_hand=5 WHERE sku_id=$1', [sku]);
      await api().put(decision).send({ decision: 'ACCEPTED' }).expect(200);
      await api().put(decision).send({ decision: 'ACCEPTED' }).expect(200);
      const changed = (await api().get(`/orders/${o.id}`)).body.data;
      assert.equal(changed.items[0].skuId, sku);
      assert.equal(changed.items[0].quantity, 2);
      assert.equal(changed.checkoutTotal, 10000);
      assert.equal(changed.total, 2 * newPrice);
      assert.equal(changed.amountRemaining, Math.max(0, 2 * newPrice - paid.attempt.amount));
      assert.equal(
        changed.refunds.reduce((s: number, r: any) => s + r.amount, 0),
        Math.max(0, paid.attempt.amount - 2 * newPrice),
      );
      assert.equal(
        (await one(db.pool, 'SELECT reserved FROM inventory_balances WHERE sku_id=$1', [ids.sku]))!
          .reserved,
        0,
      );
      assert.equal(
        (await one(db.pool, 'SELECT reserved FROM inventory_balances WHERE sku_id=$1', [sku]))!
          .reserved,
        2,
      );
      const picked = (
        await api('picker')
          .put(path + '/picking-items/' + changed.items[0].id)
          .set('Idempotency-Key', key())
          .send({ barcode: 'REPL', pickedQuantity: 2, expectedVersion: changed.version })
          .expect(200)
      ).body.data;
      let counter = (
        await api('picker')
          .post(path + '/ready')
          .set('Idempotency-Key', key())
          .send({ expectedVersion: picked.version })
          .expect(201)
      ).body.data;
      if (counter.amountRemaining)
        counter = (
          await api('counter')
            .post(path + '/collections')
            .set('Idempotency-Key', key())
            .send({
              method: 'CASH',
              shiftReference: 'SWAP',
              amount: counter.amountRemaining,
              expectedVersion: counter.version,
            })
            .expect(201)
        ).body.data;
      const token = (await api().get(`/orders/${o.id}/pickup-token`)).body.data.token;
      await api('counter')
        .post(path + '/handover')
        .set('Idempotency-Key', key())
        .send({ expectedVersion: counter.version, token })
        .expect(201);
    });
  }
  it('snapshots a rounded 15% pickup deposit and confirms it only through sandbox payment', async () => {
    await db.pool.query('UPDATE store_skus SET price=10001,version=version+1');
    const cart = (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
    const changed = (
      await api()
        .put(`/cart/items/${ids.sku}`)
        .send({ storeId: ids.store, quantity: 1, expectedVersion: cart.version })
        .expect(200)
    ).body.data;
    const quoteResponse = await api()
      .post('/checkout/quotes')
      .send({ cartId: cart.id, cartVersion: changed.version, slotId: ids.slot })
      .expect(201);
    const quoted = quoteResponse.body.data;
    assert.deepStrictEqual(
      {
        paymentPlan: quoted.paymentPlan,
        depositPercent: quoted.depositPercent,
        depositAmount: quoted.depositAmount,
        amountDueNow: quoted.amountDueNow,
        remainingAmount: quoted.remainingAmount,
      },
      {
        paymentPlan: 'DEPOSIT_15',
        depositPercent: 15,
        depositAmount: 1501,
        amountDueNow: 1501,
        remainingAmount: 8500,
      },
    );
    assert.deepStrictEqual(
      quoted.paymentOptions.map((option: any) => option.paymentMethod),
      ['ONLINE', 'PAY_AT_PICKUP'],
    );
    assert.strictEqual(quoted.paymentOptions[0].amountDueNow, 10001);
    assert.strictEqual(quoted.paymentOptions[1].depositAmount, 1501);
    const payload = {
      quoteId: quoted.id,
      paymentMethod: 'PAY_AT_PICKUP',
      expectedCartVersion: changed.version,
    };
    await api()
      .post('/orders')
      .set('Idempotency-Key', key())
      .send({ ...payload, depositAmount: 1 })
      .expect(400);
    const created = (
      await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(201)
    ).body.data;
    assert.strictEqual(created.status, 'PENDING_PAYMENT');
    assert.strictEqual(created.paymentPlan, 'DEPOSIT_15');
    assert.strictEqual(created.depositPercent, 15);
    assert.strictEqual(created.depositAmount, 1501);
    assert.strictEqual(created.amountDueNow, 1501);
    assert.strictEqual(created.remainingAmount, 8500);
    const attempt = (
      await api()
        .post(`/orders/${created.id}/payment-attempts`)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: created.version })
        .expect(201)
    ).body.data;
    assert.strictEqual(attempt.amount, 1501);
    assert.strictEqual(attempt.sandbox, true);
    await db.pool.query('UPDATE payment_attempts SET amount=1500 WHERE id=$1', [attempt.id]);
    const mismatched = await api()
      .post(`/orders/${created.id}/payment-attempts/${attempt.id}/confirm-sandbox`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: created.version })
      .expect(422);
    assert.strictEqual(mismatched.body.error.code, 'PAYMENT_AMOUNT_MISMATCH');
    assert.strictEqual(
      (await one(db.pool, 'SELECT status FROM orders'))!.status,
      'PENDING_PAYMENT',
    );
    await db.pool.query('UPDATE payment_attempts SET amount=1501 WHERE id=$1', [attempt.id]);
    await api('other')
      .post(`/orders/${created.id}/payment-attempts/${attempt.id}/confirm-sandbox`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: created.version })
      .expect(404);
    const confirmed = (
      await api()
        .post(`/orders/${created.id}/payment-attempts/${attempt.id}/confirm-sandbox`)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: created.version })
        .expect(200)
    ).body.data;
    assert.strictEqual(confirmed.status, 'CONFIRMED');
    assert.strictEqual(confirmed.paymentStatus, 'PARTIALLY_PAID');
    assert.strictEqual(confirmed.amountPaid, 1501);
    assert.strictEqual(confirmed.amountRemaining, 8500);
    assert.strictEqual(
      (await one(db.pool, 'SELECT status FROM inventory_reservations'))!.status,
      'COMMITTED',
    );
  });
  it('rejects a paid order before creating it when online payment is disabled after the quote', async (t) => {
    const payload = await quote();
    const env = app.get<Env>(ENV);
    const previous = env.PAYMENT_MODE;
    t.after(() => {
      env.PAYMENT_MODE = previous;
    });
    env.PAYMENT_MODE = 'disabled';
    const response = await api()
      .post('/orders')
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(503);
    assert.equal(response.body.error.code, 'PAYMENT_UNAVAILABLE');
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM orders'))!.n, 0);
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM payment_attempts'))!.n, 0);
  });
  it('confirms a zero-total pickup order even when online payment is disabled', async (t) => {
    const env = app.get<Env>(ENV);
    const previous = env.PAYMENT_MODE;
    env.PAYMENT_MODE = 'disabled';
    t.after(() => {
      env.PAYMENT_MODE = previous;
    });
    await db.pool.query(
      "INSERT INTO vouchers(code,discount_type,value,quota,valid_from,valid_until) VALUES('FREE','PERCENT',100,1,now()-interval '1 day',now()+interval '1 day')",
    );
    const payload = await quote('customer', 'FREE');
    const created = (
      await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(201)
    ).body.data;
    assert.strictEqual(created.total, 0);
    assert.strictEqual(created.status, 'CONFIRMED');
    assert.strictEqual(created.depositAmount, 0);
    assert.strictEqual(created.amountDueNow, 0);
    assert.strictEqual(created.remainingAmount, 0);
    assert.strictEqual(created.paymentStatus, 'PAID');
    assert.strictEqual(
      (await one(db.pool, 'SELECT count(*)::int AS n FROM payment_attempts'))!.n,
      0,
    );
  });
  it('tracks a full deposit refund when the customer cancels after paying', async () => {
    const o = await order();
    const cancelled = (
      await api()
        .post(`/orders/${o.id}/cancel`)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: o.version, reason: 'Khách đổi kế hoạch' })
        .expect(201)
    ).body.data;
    assert.strictEqual(cancelled.status, 'CANCELLED');
    assert.strictEqual(cancelled.paymentStatus, 'REFUND_PENDING');
    assert.strictEqual(cancelled.refunds.length, 1);
    assert.strictEqual(cancelled.refunds[0].amount, o.depositAmount);
  });
  it('rejects changed prices and expired quote before reserving', async () => {
    const payload = await quote();
    await db.pool.query('UPDATE store_skus SET price=12000,version=version+1');
    const r = await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(409);
    assert.strictEqual(r.body.error.code, 'PRICE_CHANGED');
    await db.pool.query("UPDATE checkout_quotes SET expires_at=now()-interval '1 second'");
    await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(410);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      0,
    );
  });
  it('rejects a quote for another checkout store before consuming it', async () => {
    const payload = await quote();
    const wrong = await api()
      .post('/orders')
      .set('Idempotency-Key', key())
      .send({ ...payload, expectedStoreId: ids.otherStore })
      .expect(409);
    assert.equal(wrong.body.error.code, 'STORE_CHANGED');
    const correct = await api()
      .post('/orders')
      .set('Idempotency-Key', key())
      .send({ ...payload, expectedStoreId: ids.store })
      .expect(201);
    assert.equal(correct.body.data.storeId, ids.store);
  });
  it('checks expiry through the pickup window at quote and order creation', async () => {
    // Tomorrow at 22:00 to midnight in the store. The last possible pickup is still tomorrow.
    await db.pool.query(`UPDATE fulfillment_slots SET
      starts_at=((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + interval '1 day 22 hours') AT TIME ZONE 'Asia/Ho_Chi_Minh',
      ends_at=((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + interval '2 days') AT TIME ZONE 'Asia/Ho_Chi_Minh'`);
    await db.pool.query(
      "UPDATE store_skus SET expires_on=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+1",
    );
    const payload = await quote();
    await db.pool.query(
      "UPDATE store_skus SET expires_on=(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date",
    );
    const cart = (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
    assert.equal(cart.items[0].unavailableReason, null);
    const rejected = await api()
      .post('/checkout/quotes')
      .send({ cartId: cart.id, cartVersion: cart.version, slotId: ids.slot })
      .expect(409);
    assert.equal(rejected.body.error.code, 'EXPIRES_BEFORE_PICKUP');
    const orderResult = await api()
      .post('/orders')
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(409);
    assert.equal(orderResult.body.error.code, 'EXPIRES_BEFORE_PICKUP');
    assert.equal((await one(db.pool, 'SELECT count(*) AS n FROM orders'))!.n, 0);
    await db.pool.query('UPDATE store_skus SET active=false');
    const unavailable = (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
    assert.equal(unavailable.items[0].unavailableReason, 'DISCONTINUED');
    assert.ok(unavailable.items[0].available > 0);
    await request(app.getHttpServer())
      .delete(`/api/v1/cart/items/${ids.sku}`)
      .auth(tokens.customer, { type: 'bearer' })
      .send({ storeId: ids.store, expectedVersion: cart.version })
      .expect(200);
  });
  it('hands over a fully settled order after refunding a duplicate online payment', async () => {
    await db.pool.query('UPDATE stores SET latitude=21.0285,longitude=105.8542 WHERE id=$1', [
      ids.store,
    ]);
    const o = await order('customer', true);
    assert.equal(o.store.latitude, 21.0285);
    assert.equal(o.store.longitude, 105.8542);
    const first = await sandbox(o, 'FAILED');
    await webhook(first.body, first.timestamp).expect(200);
    const retry = await sandbox(o);
    await webhook(retry.body, retry.timestamp).expect(200);
    const late = JSON.stringify({ ...JSON.parse(first.body), eventId: key(), status: 'PAID' });
    await webhook(late, first.timestamp).expect(200);
    const duplicate = (await api().get(`/orders/${o.id}`).expect(200)).body.data;
    assert.equal(duplicate.amountPaid, 2 * o.total);
    assert.equal(duplicate.refunds[0].status, 'REQUESTED');
    await api('manager')
      .post(`/stores/${ids.store}/refunds/${duplicate.refunds[0].id}/confirm-sandbox`)
      .set('Idempotency-Key', key())
      .send({})
      .expect(201);
    const atCounter = await ready(duplicate);
    assert.equal(atCounter.amountRefunded, o.total);
    assert.equal(atCounter.paymentStatus, 'PAID');
    assert.equal(atCounter.amountRemaining, 0);
    const token = (await api().get(`/orders/${o.id}/pickup-token`).expect(200)).body.data.token;
    const completed = await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/handover`)
      .set('Idempotency-Key', key())
      .send({ token, expectedVersion: atCounter.version })
      .expect(201);
    assert.equal(completed.body.data.status, 'COMPLETED');
  });
  it('serializes concurrent checkout for the last SKU', async () => {
    await db.pool.query('UPDATE inventory_balances SET on_hand=1');
    const [a, b] = await Promise.all([quote(), quote('other')]);
    const results = await Promise.all([
      api().post('/orders').set('Idempotency-Key', key()).send(a),
      api('other').post('/orders').set('Idempotency-Key', key()).send(b),
    ]);
    assert.deepStrictEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      1,
    );
    assert.strictEqual((await one(db.pool, 'SELECT count(*)::int AS n FROM orders'))!.n, 1);
  });
  it('serializes concurrent checkout for the last slot', async () => {
    await db.pool.query('UPDATE fulfillment_slots SET capacity=1');
    const [a, b] = await Promise.all([quote(), quote('other')]);
    const results = await Promise.all([
      api().post('/orders').set('Idempotency-Key', key()).send(a),
      api('other').post('/orders').set('Idempotency-Key', key()).send(b),
    ]);
    assert.deepStrictEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.strictEqual(
      (await one(db.pool, 'SELECT allocated_count FROM fulfillment_slots'))!.allocated_count,
      1,
    );
  });
  it('enforces voucher quota and releases it exactly once on cancellation', async () => {
    await db.pool.query(
      "INSERT INTO vouchers(code,discount_type,value,quota,valid_from,valid_until) VALUES('LAST','FIXED',1000,1,now()-interval '1 day',now()+interval '1 day')",
    );
    const [a, b] = await Promise.all([quote('customer', 'LAST'), quote('other', 'LAST')]);
    const results = await Promise.all([
      api().post('/orders').set('Idempotency-Key', key()).send(a),
      api('other').post('/orders').set('Idempotency-Key', key()).send(b),
    ]);
    assert.strictEqual(results.filter((r) => r.status === 201).length, 1);
    const winner = results.findIndex((r) => r.status === 201),
      role: Role = winner === 0 ? 'customer' : 'other',
      o = results[winner].body.data,
      k = key();
    assert.strictEqual(o.total, 9000);
    await api(role)
      .post(`/orders/${o.id}/cancel`)
      .set('Idempotency-Key', k)
      .send({ expectedVersion: o.version, reason: 'Không cần nữa' })
      .expect(201);
    await api(role)
      .post(`/orders/${o.id}/cancel`)
      .set('Idempotency-Key', k)
      .send({ expectedVersion: o.version, reason: 'Không cần nữa' })
      .expect(201);
    assert.strictEqual(
      (await one(db.pool, 'SELECT allocated_count FROM vouchers'))!.allocated_count,
      0,
    );
  });
  it('denies cross-user and cross-store access while managers inherit picker access', async () => {
    const o = await order();
    await api('other').get(`/orders/${o.id}`).expect(404);
    await api('picker')
      .post(`/stores/${ids.otherStore}/orders/${o.id}/claim`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version })
      .expect(403);
    await api('manager')
      .post(`/stores/${ids.store}/orders/${o.id}/claim`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version })
      .expect(201);
  });
  it('blocks READY for incomplete picking and wrong barcode', async () => {
    const o = await order();
    const picking = (
      await api('picker')
        .post(`/stores/${ids.store}/orders/${o.id}/claim`)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: o.version })
        .expect(201)
    ).body.data;
    await api('picker')
      .post(`/stores/${ids.store}/orders/${o.id}/ready`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: picking.version })
      .expect(409);
    await api('picker')
      .put(`/stores/${ids.store}/orders/${o.id}/picking-items/${o.items[0].id}`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: picking.version, barcode: 'WRONG', pickedQuantity: 1 })
      .expect(422);
  });
  it('fails closed when a deposit order reaches READY without a paid deposit', async () => {
    const payload = await quote();
    const created = (
      await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(201)
    ).body.data;
    assert.strictEqual(created.status, 'PENDING_PAYMENT');
    await db.pool.query("UPDATE orders SET status='READY' WHERE id=$1", [created.id]);
    const response = await api('counter')
      .post(`/stores/${ids.store}/orders/${created.id}/collections`)
      .set('Idempotency-Key', key())
      .send({
        amount: created.remainingAmount,
        method: 'CASH',
        shiftReference: 'UNPAID-DEPOSIT',
        expectedVersion: created.version,
      })
      .expect(422);
    assert.strictEqual(response.body.error.code, 'DEPOSIT_REQUIRED');
    assert.strictEqual(
      (await one(db.pool, 'SELECT count(*)::int AS n FROM counter_collections'))!.n,
      0,
    );
  });
  it('scopes chat to an order and its staff, then deletes the session atomically on handover', async () => {
    const inbox = '/chat/threads';
    const storeInbox = `/chat/stores/${ids.store}/threads`;
    await request(app.getHttpServer()).get(`/api/v1${inbox}`).expect(401);
    await api().get(storeInbox).expect(403);
    const first = await ready();
    const second = await order();
    const messages = `/chat/orders/${first.id}/messages`;
    const secondMessages = `/chat/orders/${second.id}/messages`;
    const read = `/chat/orders/${first.id}/read`;
    assert.deepEqual((await api().get(messages).expect(200)).body.data.items, []);
    assert.deepEqual((await api('manager').get(storeInbox).expect(200)).body.data.items, []);
    await api('other').get(messages).expect(404);
    await api('other').put(read).send({ through: 1 }).expect(404);
    await api('picker').get(secondMessages).expect(404);
    await api('picker')
      .post(secondMessages)
      .set('Idempotency-Key', key())
      .send({ body: 'Chưa được phân' })
      .expect(404);
    await db.pool.query(
      "INSERT INTO store_memberships(user_id,store_id,role) VALUES($1,$2,'MANAGER')",
      [ids.other, ids.otherStore],
    );
    await api('other').get(messages).expect(404);
    await api().post(messages).set('Idempotency-Key', key()).send({ body: '   ' }).expect(400);
    await api()
      .post(messages)
      .set('Idempotency-Key', key())
      .send({ body: 'a'.repeat(2001) })
      .expect(400);

    const retryKey = key();
    const input = { body: '  Đơn này đã sẵn sàng chưa?  ' };
    const send = () =>
      api().post(messages).set('Idempotency-Key', retryKey).send(input).expect(201);
    const [sent, retry] = await Promise.all([send(), send()]);
    assert.equal(retry.body.data.id, sent.body.data.id);
    const customerHistory = (await api().get(messages).expect(200)).body.data;
    assert.equal(customerHistory.thread.orderCode, first.code);
    assert.equal(customerHistory.items.length, 1);
    assert.equal(customerHistory.items[0].body, 'Đơn này đã sẵn sàng chưa?');
    await api()
      .post(secondMessages)
      .set('Idempotency-Key', key())
      .send({ body: 'Đơn thứ hai' })
      .expect(201);
    assert.equal((await api('counter').get(storeInbox).expect(200)).body.data.items.length, 2);
    const pickerInbox = (await api('picker').get(storeInbox).expect(200)).body.data.items;
    assert.equal(pickerInbox.length, 1);
    assert.equal(pickerInbox[0].id, first.id);
    assert.equal(pickerInbox[0].unread, true);
    await api('picker').put(read).send({ through: sent.body.data.id }).expect(200);
    assert.equal(
      (await api('picker').get(storeInbox).expect(200)).body.data.items[0].unread,
      false,
    );

    const reply = (
      await api('picker')
        .post(messages)
        .set('Idempotency-Key', key())
        .send({ body: 'Đơn đã sẵn sàng.' })
        .expect(201)
    ).body.data;
    const page = (await api().get(`${messages}?limit=1`).expect(200)).body.data;
    assert.equal(page.thread.unread, true);
    assert.equal(page.items[0].senderSide, 'STORE');
    assert.equal(page.items[0].id, reply.id);
    const older = (await api().get(`${messages}?limit=1&before=${page.nextBefore}`).expect(200))
      .body.data;
    assert.equal(older.items[0].id, sent.body.data.id);
    assert.equal(older.nextBefore, null);
    await api().put(read).send({ through: reply.id }).expect(200);
    const token = (await api().get(`/orders/${first.id}/pickup-token`).expect(200)).body.data.token;
    const orderPath = `/stores/${ids.store}/orders/${first.id}`;
    const collected = (
      await api('counter')
        .post(`${orderPath}/collections`)
        .set('Idempotency-Key', key())
        .send({
          amount: first.amountRemaining,
          method: 'CASH',
          shiftReference: 'CHAT',
          expectedVersion: first.version,
        })
        .expect(201)
    ).body.data;
    const [handover, late] = await Promise.all([
      api('counter')
        .post(`${orderPath}/handover`)
        .set('Idempotency-Key', key())
        .send({ token, expectedVersion: collected.version })
        .expect(201),
      api().post(messages).set('Idempotency-Key', key()).send({ body: 'Tin đồng thời' }),
    ]);
    assert.equal(handover.body.data.status, 'COMPLETED');
    assert.ok([201, 410].includes(late.status));
    await api().get(messages).expect(410);
    await api('counter').get(messages).expect(410);
    await api().post(messages).set('Idempotency-Key', retryKey).send(input).expect(410);
    await api().put(read).send({ through: reply.id }).expect(410);
    assert.equal(
      (await one(db.pool, 'SELECT count(*) AS n FROM order_chat_messages WHERE order_id=$1', [
        first.id,
      ]))!.n,
      0,
    );
    assert.equal(
      (await one(db.pool, 'SELECT count(*) AS n FROM order_chat_threads WHERE order_id=$1', [
        first.id,
      ]))!.n,
      0,
    );
    const remaining = (await api().get(inbox).expect(200)).body.data.items;
    assert.deepEqual(
      remaining.map((item: any) => item.id),
      [second.id],
    );
    assert.equal(remaining[0].lastMessage, 'Đơn thứ hai');
    await api()
      .post(`/orders/${second.id}/cancel`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: second.version, reason: 'Đổi kế hoạch' })
      .expect(201);
    await api().get(secondMessages).expect(410);
    const unpaid = await order('customer', true);
    const unpaidChat = `/chat/orders/${unpaid.id}/messages`;
    await api()
      .post(unpaidChat)
      .set('Idempotency-Key', key())
      .send({ body: 'Hỏi trước thanh toán' })
      .expect(201);
    await db.pool.query("UPDATE orders SET expires_at=now()-interval '1 second' WHERE id=$1", [
      unpaid.id,
    ]);
    await app.get(JobsService).expire();
    await api().get(unpaidChat).expect(410);
    assert.equal((await one(db.pool, 'SELECT count(*) AS n FROM order_chat_messages'))!.n, 0);
  });
  it('allows one editable review per completed order and publishes the average without customer identifiers', async () => {
    const o = await ready();
    const path = `/orders/${o.id}/review`;
    const feed = `/api/v1/stores/${ids.store}/reviews`;
    const publicApi = () => request(app.getHttpServer());
    assert.deepEqual((await publicApi().get(feed).expect(200)).body.data.summary, {
      average: null,
      count: 0,
    });
    await publicApi().put(`/api/v1${path}`).send({ rating: 5 }).expect(401);
    await api().put(path).send({ rating: 5 }).expect(409);
    const token = (await api().get(`/orders/${o.id}/pickup-token`).expect(200)).body.data.token;
    const collected = (
      await api('counter')
        .post(`/stores/${ids.store}/orders/${o.id}/collections`)
        .set('Idempotency-Key', key())
        .send({
          amount: o.amountRemaining,
          method: 'CASH',
          shiftReference: 'REVIEW',
          expectedVersion: o.version,
        })
        .expect(201)
    ).body.data;
    await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/handover`)
      .set('Idempotency-Key', key())
      .send({ token, expectedVersion: collected.version })
      .expect(201);
    await api('other').get(path).expect(404);
    await api('other').put(path).send({ rating: 5 }).expect(404);
    await api('manager').put(path).send({ rating: 5 }).expect(403);
    await api().put(path).send({ rating: 6 }).expect(400);
    await api()
      .put(path)
      .send({ rating: 2, comment: 'a'.repeat(501) })
      .expect(400);
    assert.equal((await api().get(path).expect(200)).body.data.review, null);
    const first = (
      await api().put(path).send({ rating: 5, comment: '  Soạn hàng nhanh  ' }).expect(200)
    ).body.data;
    assert.equal(first.comment, 'Soạn hàng nhanh');
    const updated = (await api().put(path).send({ rating: 4 }).expect(200)).body.data;
    assert.equal(updated.id, first.id);
    assert.equal(updated.comment, '');
    assert.deepEqual((await api().get(path).expect(200)).body.data.review, updated);

    const second = await order('other');
    await db.pool.query("UPDATE orders SET status='COMPLETED',completed_at=now() WHERE id=$1", [
      second.id,
    ]);
    await api('other')
      .put(`/orders/${second.id}/review`)
      .send({ rating: 3, comment: 'Đúng giờ' })
      .expect(200);
    const page = (await publicApi().get(`${feed}?limit=1`).expect(200)).body.data;
    assert.deepEqual(page.summary, { average: 3.5, count: 2 });
    assert.equal(page.items[0].rating, 3);
    assert.equal(page.items[0].comment, 'Đúng giờ');
    assert.deepEqual(Object.keys(page.items[0]).sort(), [
      'comment',
      'createdAt',
      'id',
      'rating',
      'updatedAt',
    ]);
    const next = (await publicApi().get(`${feed}?limit=1&cursor=${page.nextCursor}`).expect(200))
      .body.data;
    assert.deepEqual(next.summary, page.summary);
    assert.equal(next.items[0].id, first.id);
    assert.equal(next.nextCursor, null);
    assert.equal(
      (await publicApi().get(`/api/v1/stores/${ids.otherStore}/reviews`).expect(200)).body.data
        .summary.count,
      0,
    );
  });
  it('completes cash collection and handover exactly once', async () => {
    let o = await ready();
    const token = (await api().get(`/orders/${o.id}/pickup-token`).expect(200)).body.data.token;
    await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/handover`)
      .set('Idempotency-Key', key())
      .send({ token, expectedVersion: o.version })
      .expect(422);
    await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/collections`)
      .set('Idempotency-Key', key())
      .send({
        amount: o.total,
        method: 'CASH',
        shiftReference: 'SHIFT-WRONG',
        expectedVersion: o.version,
      })
      .expect(422);
    o = (
      await api('counter')
        .post(`/stores/${ids.store}/orders/${o.id}/collections`)
        .set('Idempotency-Key', key())
        .send({
          amount: o.remainingAmount,
          method: 'CASH',
          shiftReference: 'SHIFT-1',
          expectedVersion: o.version,
        })
        .expect(201)
    ).body.data;
    const duplicate = await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/collections`)
      .set('Idempotency-Key', key())
      .send({
        amount: o.remainingAmount,
        method: 'CASH',
        shiftReference: 'SHIFT-2',
        expectedVersion: o.version,
      })
      .expect(409);
    assert.strictEqual(duplicate.body.error.code, 'CASH_ALREADY_COLLECTED');
    assert.strictEqual(
      (await one(db.pool, 'SELECT count(*)::int AS n FROM counter_collections'))!.n,
      1,
    );
    const k = key(),
      payload = { token, expectedVersion: o.version };
    const first = await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/handover`)
      .set('Idempotency-Key', k)
      .send(payload)
      .expect(201);
    assert.strictEqual(first.body.data.status, 'COMPLETED');
    await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/handover`)
      .set('Idempotency-Key', k)
      .send(payload)
      .expect(201);
    await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/handover`)
      .set('Idempotency-Key', key())
      .send({ token, expectedVersion: first.body.data.version })
      .expect(409);
    const balance = await one(db.pool, 'SELECT * FROM inventory_balances');
    assert.strictEqual(balance!.on_hand, 9);
    assert.strictEqual(balance!.reserved, 0);
    assert.strictEqual(
      (await one(db.pool, 'SELECT allocated_count FROM fulfillment_slots'))!.allocated_count,
      1,
    );
  });
  it('rotates tokens and revokes old QR', async () => {
    const o = await ready();
    const token = (await api().get(`/orders/${o.id}/pickup-token`).expect(200)).body.data.token;
    await api()
      .post(`/orders/${o.id}/pickup-token/rotate`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version })
      .expect(201);
    await api('counter').post(`/stores/${ids.store}/pickup/lookup`).send({ token }).expect(410);
    const next = (await api().get(`/orders/${o.id}/pickup-token`).expect(200)).body.data.token;
    assert.notStrictEqual(next, token);
    await api('counter')
      .post(`/stores/${ids.store}/pickup/lookup`)
      .send({ token: next })
      .expect(201);
  });
  it('protects reserved stock from negative adjustment and immutable history', async () => {
    await order();
    const balance = await one(db.pool, 'SELECT version FROM inventory_balances');
    await api('manager')
      .post(`/stores/${ids.store}/inventory/adjustments`)
      .set('Idempotency-Key', key())
      .send({ skuId: ids.sku, delta: -10, reason: 'Kiểm kê', expectedVersion: balance!.version })
      .expect(422);
    await assert.rejects(db.pool.query('UPDATE stock_movements SET delta_on_hand=999'), {
      code: '23514',
    });
    await assert.rejects(db.pool.query('UPDATE inventory_balances SET on_hand=-1'), {
      code: '23514',
    });
  });
  for (const scenario of ['deposit', 'full', 'late'] as const) {
    it(
      'settles a ZaloPay checkout (' + scenario + ') once through the callback or worker',
      async (t) => {
        const env = app.get<Env>(ENV);
        const saved = { ...env };
        Object.assign(env, {
          PAYMENT_MODE: 'zalopay',
          ZALOPAY_ENV: 'sandbox',
          ZALOPAY_APP_ID: '12345',
          ZALOPAY_KEY1: 'test-request-key',
          ZALOPAY_KEY2: 'test-callback-key',
          SHOPGO_PUBLIC_ORIGIN: 'https://shopgo.example.test',
          RESERVATION_TTL_SECONDS: 600,
        });
        t.after(() =>
          Object.assign(env, saved, {
            ZALOPAY_APP_ID: saved.ZALOPAY_APP_ID,
            ZALOPAY_KEY1: saved.ZALOPAY_KEY1,
            ZALOPAY_KEY2: saved.ZALOPAY_KEY2,
            SHOPGO_PUBLIC_ORIGIN: saved.SHOPGO_PUBLIC_ORIGIN,
          }),
        );
        const payload = await quote();
        if (scenario === 'full') payload.paymentMethod = 'ONLINE';
        const placed = (
          await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(201)
        ).body.data;
        const amount = scenario === 'full' ? placed.total : Math.ceil(placed.total * 0.15);
        const url = 'https://sbgateway.zalopay.vn/openinapp?order=test';
        const transaction = '90071992547409931';
        let creates = 0,
          queries = 0;
        t.mock.method(globalThis, 'fetch', async (endpoint: string, options: RequestInit) => {
          const body = JSON.parse(String(options.body));
          if (endpoint === 'https://sb-openapi.zalopay.vn/v2/query') {
            queries++;
            assert.equal(
              body.mac,
              hmac(env.ZALOPAY_KEY1!, [12345, body.app_trans_id, env.ZALOPAY_KEY1].join('|')),
            );
            return new Response(
              '{"return_code":1,"amount":' + amount + ',"zp_trans_id":' + transaction + '}',
            );
          }
          assert.equal(endpoint, 'https://sb-openapi.zalopay.vn/v2/create');
          assert.equal(
            body.callback_url,
            env.SHOPGO_PUBLIC_ORIGIN + '/api/v1/payments/zalopay/callback',
          );
          assert.equal(
            JSON.parse(body.embed_data).redirecturl,
            env.SHOPGO_PUBLIC_ORIGIN + '/don-hang/' + placed.id,
          );
          assert.match(body.app_trans_id, /^\d{6}_[0-9a-f]{32}$/);
          assert.equal(
            body.mac,
            hmac(
              env.ZALOPAY_KEY1!,
              [
                12345,
                body.app_trans_id,
                ids.customer,
                amount,
                body.app_time,
                body.embed_data,
                '[]',
              ].join('|'),
            ),
          );
          assert.ok(body.expire_duration_seconds >= 300 && body.expire_duration_seconds <= 600);
          creates++;
          return Response.json({ return_code: 1, order_url: url });
        });
        const start = () =>
          api()
            .post('/orders/' + placed.id + '/payment-attempts')
            .set('Idempotency-Key', key())
            .send({ expectedVersion: placed.version });
        const attempt = (await start().expect(201)).body.data;
        assert.equal(attempt.amount, amount);
        assert.equal(attempt.checkoutUrl, url);
        assert.equal((await start().expect(201)).body.data.id, attempt.id);
        assert.equal(creates, 1);
        const callback = (value: number, secret = env.ZALOPAY_KEY2!) => {
          const data =
            JSON.stringify({
              app_id: 12345,
              app_trans_id: attempt.providerReference,
              amount: value,
            }).slice(0, -1) +
            ',"zp_trans_id":' +
            transaction +
            '}';
          return request(app.getHttpServer())
            .post('/api/v1/payments/zalopay/callback')
            .send({ type: 1, data, mac: hmac(secret, data) })
            .expect(200);
        };
        assert.equal((await callback(amount, 'incorrect-key')).body.return_code, -1);
        assert.equal((await callback(amount + 1)).body.return_code, 0);
        assert.equal((await api().get('/orders/' + placed.id)).body.data.status, 'PENDING_PAYMENT');
        if (scenario === 'late')
          await db.pool.query(
            "UPDATE orders SET expires_at=now()-interval '1 minute' WHERE id=$1",
            [placed.id],
          );
        if (scenario === 'full') {
          await db.pool.query('UPDATE payment_attempts SET next_query_at=now() WHERE id=$1', [
            attempt.id,
          ]);
          await app.get(PaymentsService).reconcileZaloPay();
          assert.equal(queries, 1);
          assert.equal((await api().get('/orders/' + placed.id)).body.data.status, 'CONFIRMED');
        }
        assert.deepEqual((await callback(amount)).body, {
          return_code: 1,
          return_message: 'Success',
        });
        assert.equal((await callback(amount)).body.return_code, 1);
        const updated = (await api().get('/orders/' + placed.id)).body.data;
        assert.equal(updated.status, scenario === 'late' ? 'EXPIRED' : 'CONFIRMED');
        assert.equal(updated.amountPaid, amount);
        if (scenario === 'late') assert.equal(updated.paymentStatus, 'REFUND_PENDING');
        assert.equal(
          (await one(db.pool, 'SELECT gateway_transaction_id FROM payment_attempts WHERE id=$1', [
            attempt.id,
          ]))!.gateway_transaction_id,
          transaction,
        );
        assert.equal(
          (await one(db.pool, 'SELECT count(*)::int AS count FROM payment_webhook_inbox'))!.count,
          1,
        );
      },
    );
  }
  it('validates signed webhook and deduplicates payment', async () => {
    const o = await order('customer', true),
      w = await sandbox(o);
    assert.strictEqual(o.paymentPlan, 'FULL_ONLINE');
    assert.strictEqual(o.amountDueNow, o.total);
    assert.strictEqual(o.remainingAmount, 0);
    assert.strictEqual(w.attempt.amount, o.total);
    await webhook(w.body, w.timestamp, 'invalid').expect(401);
    await webhook(w.body, w.timestamp).expect(200);
    await webhook(w.body, w.timestamp).expect(200);
    const updated = (await api().get(`/orders/${o.id}`).expect(200)).body.data;
    assert.strictEqual(updated.status, 'CONFIRMED');
    assert.strictEqual(updated.paymentStatus, 'PAID');
    assert.strictEqual(
      (await one(db.pool, 'SELECT count(*)::int AS n FROM payment_webhook_inbox'))!.n,
      1,
    );
    assert.strictEqual(
      (await one(db.pool, 'SELECT status FROM inventory_reservations'))!.status,
      'COMMITTED',
    );
  });
  it('rejects webhook amount mismatch without recording a payment', async () => {
    const o = await order('customer', true),
      w = await sandbox(o),
      payload = JSON.parse(w.body);
    payload.amount++;
    await webhook(JSON.stringify(payload), w.timestamp).expect(422);
    assert.strictEqual(
      (await one(db.pool, 'SELECT status FROM orders'))!.status,
      'PENDING_PAYMENT',
    );
  });
  it('rejects a signed webhook when the stored attempt no longer matches the order amount due', async () => {
    const o = await order('customer', true),
      w = await sandbox(o),
      payload = JSON.parse(w.body);
    payload.amount--;
    await db.pool.query('UPDATE payment_attempts SET amount=$2 WHERE id=$1', [
      w.attempt.id,
      payload.amount,
    ]);
    const response = await webhook(JSON.stringify(payload), w.timestamp).expect(422);
    assert.strictEqual(response.body.error.code, 'PAYMENT_AMOUNT_MISMATCH');
    assert.strictEqual(
      (await one(db.pool, 'SELECT status FROM orders'))!.status,
      'PENDING_PAYMENT',
    );
    assert.strictEqual(
      (await one(db.pool, 'SELECT status FROM payment_attempts'))!.status,
      'PENDING',
    );
  });
  it('late payment expires order and creates a tracked refund, never revives', async () => {
    const o = await order('customer', true),
      w = await sandbox(o);
    await db.pool.query("UPDATE orders SET expires_at=now()-interval '1 second' WHERE id=$1", [
      o.id,
    ]);
    await webhook(w.body, w.timestamp).expect(200);
    const updated = (await api().get(`/orders/${o.id}`).expect(200)).body.data;
    assert.strictEqual(updated.status, 'EXPIRED');
    assert.strictEqual(updated.paymentStatus, 'REFUND_PENDING');
    assert.strictEqual(updated.refunds[0].amount, o.total);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      0,
    );
    await api('manager')
      .post(`/stores/${ids.store}/refunds/${updated.refunds[0].id}/confirm-sandbox`)
      .set('Idempotency-Key', key())
      .expect(201);
    assert.strictEqual((await api().get(`/orders/${o.id}`)).body.data.paymentStatus, 'REFUNDED');
  });
  it('separates updates, news and private order tracking and remembers what each customer has read', async () => {
    const publish = (role: Role, kind: string, title: string, requestKey = key()) =>
      api(role)
        .post('/admin/announcements')
        .set('Idempotency-Key', requestKey)
        .send({ kind, title, body: 'Nội dung thông báo' });
    await publish('manager', 'news', 'Bản tin').expect(403);
    const sale = (await publish('admin', 'promotion', 'Ưu đãi').expect(201)).body.data;
    const release = (await publish('admin', 'release', 'Bản cập nhật').expect(201)).body.data;
    const k = key(),
      news = (await publish('admin', 'news', 'Bản tin', k).expect(201)).body.data;
    assert.equal((await publish('admin', 'news', 'Bản tin', k).expect(201)).body.data.id, news.id);
    const first = (await api().get('/notifications?category=updates&limit=1').expect(200)).body
      .data;
    assert.equal(first.items[0].id, release.id);
    const next = (
      await api()
        .get('/notifications?category=updates&limit=1&cursor=' + first.nextCursor)
        .expect(200)
    ).body.data;
    assert.deepEqual(
      next.items.map((i: any) => i.id),
      [sale.id],
    );
    await api()
      .put('/notifications/' + news.id + '/read')
      .expect(200);
    assert.deepEqual(
      (await api().get('/notifications?category=news&unread=true')).body.data.items,
      [],
    );
    assert.equal(
      (await api('other').get('/notifications?category=news&unread=true')).body.data.items[0].id,
      news.id,
    );
    assert.ok((await api().get('/notifications?category=news')).body.data.items[0].readAt);
    const placed = await order();
    await app.get(JobsService).dispatch();
    const tracking = (await api().get('/notifications?category=tracking').expect(200)).body.data
      .items;
    assert.deepEqual(
      tracking.map((i: any) => i.payload.status),
      ['CONFIRMED', 'PENDING_PAYMENT'],
    );
    assert.ok(tracking.every((i: any) => i.payload.orderId === placed.id));
    await api('other')
      .put('/notifications/' + tracking[0].id + '/read')
      .expect(404);
    assert.deepEqual(
      (await api('other').get('/notifications?category=tracking')).body.data.items,
      [],
    );
    await api()
      .put('/notifications/' + tracking[0].id + '/read')
      .expect(200);
    assert.equal(
      (await api().get('/notifications?category=tracking&unread=true')).body.data.items.length,
      1,
    );
  });
  it('expiry workers release ACTIVE only; outbox delivery is idempotent', async () => {
    const online = await order('customer', true);
    await order('other');
    await db.pool.query("UPDATE orders SET expires_at=now()-interval '1 second' WHERE id=$1", [
      online.id,
    ]);
    const jobs = app.get(JobsService);
    await Promise.all([jobs.expire(), jobs.expire()]);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      1,
    );
    await jobs.dispatch();
    await jobs.dispatch();
    const deliveries = await db.pool.query(
      "SELECT payload->>'status' AS status,count(*)::int AS n FROM notification_deliveries GROUP BY 1 ORDER BY 1",
    );
    assert.deepEqual(deliveries.rows, [
      { status: 'CONFIRMED', n: 1 },
      { status: 'EXPIRED', n: 1 },
      { status: 'PENDING_PAYMENT', n: 2 },
    ]);
  });
  it('scopes chats to their owner and greets the customer without a provider', async () => {
    const conversation = (
      await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
    ).body.data;
    await api('other')
      .post(`/assistant/conversations/${conversation.id}/messages`)
      .send({ message: 'hello' })
      .expect(404);
    await api()
      .post(`/assistant/conversations/${conversation.id}/messages`)
      .send({ message: 'hello' })
      .expect(201)
      .expect((r) => assert.equal(r.body.data.modelVersion, 'shopgo-dialogue-v1'));
    await api('manager').post('/assistant/conversations').send({ storeId: ids.store }).expect(403);
    const recommendations = await api().get(`/recommendations?storeId=${ids.store}`).expect(200);
    assert.strictEqual(recommendations.body.data.personalized, false);
    await api('manager').get(`/recommendations?storeId=${ids.store}`).expect(403);
  });
  it('Mầm introduces itself and remembers a name in a conversation without a store', async () => {
    const conv = (await api().post('/assistant/conversations').send({}).expect(201)).body.data;
    assert.equal(conv.storeId, null);
    const path = '/assistant/conversations/' + conv.id + '/messages';
    const ask = async (message: string) =>
      (await api().post(path).send({ message }).expect(201)).body.data;
    const intro = await ask('Chào Mầm, cho mình hỏi bạn tên gì vậy?');
    assert.match(intro.answer, /Mình tên là Mầm/);
    assert.equal(intro.chooseStore, false);
    assert.match((await ask('Mình tên là An ạ.')).answer, /Rất vui được gặp An/);
    assert.match((await ask('Mầm có nhớ tên mình không?')).answer, /là An/);
    assert.match((await ask('Cảm ơn Mầm nhiều')).answer, /Có gì đâu/);
    const shop = await ask('Mình muốn mua hai hộp sữa');
    assert.equal(shop.chooseStore, true);
    assert.equal(shop.proposal, null);
    await api('other').post(path).send({ message: 'Tên mình là gì?' }).expect(404);
    const other = (await api('other').post('/assistant/conversations').send({}).expect(201)).body
      .data;
    const otherReply = (
      await api('other')
        .post('/assistant/conversations/' + other.id + '/messages')
        .send({ message: 'Tên mình là gì?' })
        .expect(201)
    ).body.data;
    assert.equal(otherReply.answer, 'Bạn muốn Mầm gọi bạn là gì nhỉ?');
  });
  it('Mầm explains the ShopGo workflow without a selected store and links to the public guide', async () => {
    const guide = (await request(app.getHttpServer()).get('/api/v1/guide/articles').expect(200))
      .body.data;
    const asCustomer = (await api().post('/assistant/conversations').send({}).expect(201)).body
      .data;
    const path = '/assistant/conversations/' + asCustomer.id + '/messages';
    const ask = async (message: string) =>
      (await api().post(path).send({ message }).expect(201)).body.data;
    const examples = [
      [
        'Bạn hãy cho tôi biết quy trình để mua hàng đi',
        'mua-hang',
        /đặt cọc 15%.*thanh toán toàn bộ/i,
      ],
      ['Rồi sau đó làm gì?', 'theo-doi-don', /Đơn hàng của tôi/],
      ['Mã QR nhận hàng ở đâu?', 'nhan-hang', /Sẵn sàng nhận/],
      ['Bên bạn có giao tận nơi không?', 'giao-hang', /Sắp ra mắt/],
      ['Quên mật khẩu thì làm thế nào?', 'khoi-phuc-tai-khoan', /gửi mã xác minh/i],
      ['Máy báo mình phải trả trước 15%, thanh toán thế nào?', 'thanh-toan', /tại quầy/],
      ['Cách áp mã giảm giá trong giỏ?', 'uu-dai', /hạn dùng/],
      ['He thong ShopGo hoat dong the nao?', 'tong-quan', /soạn hàng/],
    ] as const;
    for (const [question, id, answer] of examples) {
      const reply = await ask(question);
      const article = guide.find((g: any) => g.id === id);
      assert.ok(article, id);
      assert.match(reply.answer, answer, question);
      assert.equal(reply.guide[0].id, id, question);
      assert.equal(reply.chooseStore, false, question);
      assert.equal(reply.proposal, null);
      assert.equal(reply.answer, article.paragraphs.join('\n\n'));
    }
    const live = await ask('Mua 2 hộp sữa cho tôi');
    assert.equal(live.chooseStore, true);
    assert.equal(live.guide, undefined);
  });
  it('Gemini can synthesize instructions only from offered ShopGo guide topics', async (t) => {
    const env = app.get<Env>(ENV);
    env.GEMINI_API_KEY = 'test-only';
    const calls: { guide: { id: string; paragraphs: string[] }[] }[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: URL, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      calls.push(JSON.parse(body.contents[0].parts[0].text));
      const result =
        calls.length === 1
          ? {
              answer: 'Chọn món và giờ nhận, sau đó thanh toán phần cọc hoặc toàn bộ.',
              guideIds: ['mua-hang'],
              chooseStore: true,
            }
          : { answer: 'Dịch vụ không có trong ShopGo.', guideIds: ['unverified-guide'] };
      return Response.json({
        candidates: [
          { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(result) }] } },
        ],
      });
    });
    try {
      const conv = (await api().post('/assistant/conversations').send({}).expect(201)).body.data;
      const path = '/assistant/conversations/' + conv.id + '/messages';
      const first = (
        await api().post(path).send({ message: 'Các bước mua hàng là gì?' }).expect(201)
      ).body.data;
      assert.equal(first.modelVersion, env.GEMINI_MODEL);
      assert.equal(first.guide[0].id, 'mua-hang');
      assert.equal(first.chooseStore, false);
      assert.ok(
        calls[0].guide.some(
          (a) => a.id === 'mua-hang' && a.paragraphs.join(' ').includes('đặt cọc 15%'),
        ),
      );
      const fallback = (
        await api().post(path).send({ message: 'Cách thanh toán tiền cọc?' }).expect(201)
      ).body.data;
      assert.equal(fallback.modelVersion, 'shopgo-guide-v1');
      assert.equal(fallback.guide[0].id, 'thanh-toan');
    } finally {
      delete env.GEMINI_API_KEY;
    }
  });
  it('Mầm answers the reported Vietnamese questions and lists only the customer’s completed purchases', async () => {
    await db.pool.query(
      `INSERT INTO orders(code,user_id,store_id,slot_id,status,payment_method,subtotal,discount,total,
      payment_plan,deposit_percent,deposit_amount,amount_due_now,remaining_amount,created_at)
      VALUES ('SG-MAM-RECENT',$1,$3,$4,'COMPLETED','ONLINE',24000,0,24000,'FULL_ONLINE',0,0,24000,0,now()),
      ('SG-MAM-EARLIER',$1,$3,$4,'COMPLETED','ONLINE',12000,0,12000,'FULL_ONLINE',0,0,12000,0,
        (date_trunc('month',now() AT TIME ZONE 'Asia/Ho_Chi_Minh')-interval '1 day') AT TIME ZONE 'Asia/Ho_Chi_Minh'),
      ('SG-MAM-PENDING',$1,$3,$4,'PENDING_PAYMENT','ONLINE',10000,0,10000,'FULL_ONLINE',0,0,10000,0,now()),
      ('SG-MAM-FOREIGN',$2,$3,$4,'COMPLETED','ONLINE',18000,0,18000,'FULL_ONLINE',0,0,18000,0,now())`,
      [ids.customer, ids.other, ids.store, ids.slot],
    );
    await db.pool.query(
      `INSERT INTO order_items(order_id,sku_id,sku_code,name,quantity,unit_price,line_total)
      SELECT id,$1,'MAM-HISTORY','Cà rốt',2,12000,24000 FROM orders WHERE code='SG-MAM-RECENT'`,
      [ids.sku],
    );
    const conversation = (await api().post('/assistant/conversations').send({}).expect(201)).body
      .data;
    const path = '/assistant/conversations/' + conversation.id + '/messages';
    const ask = async (message: string) =>
      (await api().post(path).send({ message }).expect(201)).body.data;
    const vietnamese = await ask('Bạn nói tiếng việt được không?');
    assert.match(vietnamese.answer, /Mình nói tiếng Việt được/);
    assert.equal(vietnamese.chooseStore, false);
    const all = await ask('Bạn hãy liệt kê lại các lịch sử mua hàng của tôi');
    assert.deepEqual(
      all.purchases.map((o: any) => o.code),
      ['SG-MAM-RECENT', 'SG-MAM-EARLIER'],
    );
    assert.equal(all.purchases[0].total, 24000);
    assert.deepEqual(all.purchases[0].items, [{ name: 'Cà rốt', quantity: 2 }]);
    assert.equal(all.chooseStore, false);
    assert.equal(all.proposal, null);
    assert.match((await ask('Tháng này thì sao?')).answer, /1 đơn bạn đã nhận tháng này/);
    assert.deepEqual(
      (await ask('Còn tháng trước?')).purchases.map((o: any) => o.code),
      ['SG-MAM-EARLIER'],
    );
    await db.pool.query(
      `INSERT INTO orders(code,user_id,store_id,slot_id,status,payment_method,subtotal,discount,total,
        payment_plan,deposit_percent,deposit_amount,amount_due_now,remaining_amount,created_at)
        SELECT 'SG-MAM-HISTORY'||n,$1,$2,$3,'COMPLETED','ONLINE',0,0,0,'FULL_ONLINE',0,0,0,0,
          now()-interval '3 months'-n*interval '1 day' FROM generate_series(3,5) n`,
      [ids.customer, ids.store, ids.slot],
    );
    const recent = await ask('Liệt kê 3 lịch sử mua hàng gần đây nhất của tôi');
    assert.deepEqual(
      recent.purchases.map((o: any) => o.code),
      ['SG-MAM-RECENT', 'SG-MAM-EARLIER', 'SG-MAM-HISTORY3'],
    );
    assert.match(recent.answer, /3 đơn đã nhận gần nhất/);
    assert.equal(recent.chooseStore, false);
    assert.deepEqual(
      (await ask('Cho tôi xem một đơn gần nhất')).purchases.map((o: any) => o.code),
      ['SG-MAM-RECENT'],
    );
    await api('other').post(path).send({ message: 'Lịch sử mua hàng của tôi' }).expect(404);
    const other = (await api('other').post('/assistant/conversations').send({}).expect(201)).body
      .data;
    const theirs = (
      await api('other')
        .post('/assistant/conversations/' + other.id + '/messages')
        .send({ message: 'Lich su mua hang cua toi' })
        .expect(201)
    ).body.data;
    assert.deepEqual(
      theirs.purchases.map((o: any) => o.code),
      ['SG-MAM-FOREIGN'],
    );
  });
  it('Mầm sends scoped context to Gemini for free-form conversation without a store', async (t) => {
    const env = app.get<Env>(ENV);
    env.GEMINI_API_KEY = 'test-only';
    const seen: { history: unknown[]; catalog: unknown[]; storeSelected: boolean }[] = [];
    const fetchMock = t.mock.method(
      globalThis,
      'fetch',
      async (_url: URL, options: RequestInit) => {
        const body = JSON.parse(String(options.body));
        seen.push(JSON.parse(body.contents[0].parts[0].text));
        const result =
          seen.length === 1
            ? { answer: 'Cuối tuần mình có thể cùng bạn chuẩn bị một bữa cơm gia đình.' }
            : seen.length === 2
              ? { answer: 'Gợi ý thử', items: [{ skuId: ids.sku, quantity: 1 }] }
              : { answer: 'Đã mua 50 đơn.', action: 'purchase_history' };
        return Response.json({
          candidates: [
            { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(result) }] } },
          ],
        });
      },
    );
    try {
      const conv = (
        await api().post('/assistant/conversations').send({ storeId: null }).expect(201)
      ).body.data;
      const path = '/assistant/conversations/' + conv.id + '/messages';
      await api().post(path).send({ message: 'Chào Mầm' }).expect(201);
      const answer = (
        await api()
          .post(path)
          .send({ message: 'Cuối tuần nhà tôi có khách, mình bắt đầu chuẩn bị từ đâu?' })
          .expect(201)
      ).body.data;
      assert.equal(answer.modelVersion, env.GEMINI_MODEL);
      assert.equal(answer.chooseStore, false);
      assert.equal(seen[0].storeSelected, false);
      assert.deepEqual(seen[0].catalog, []);
      assert.equal(seen[0].history.length, 2);
      await api().post(path).send({ message: 'Nói thêm đi' }).expect(503);
      const history = (
        await api()
          .post(path)
          .send({ message: 'Nhắc lại giúp mình mấy lần đi chợ ở đây.' })
          .expect(201)
      ).body.data;
      assert.deepEqual(history.purchases, []);
      assert.match(history.answer, /Mình chưa thấy đơn đã nhận nào/);
      assert.equal(fetchMock.mock.callCount(), 3);
      assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_proposals'))!.n, 0);
    } finally {
      delete env.GEMINI_API_KEY;
    }
  });
  it('replays concurrent identical checkout without creating another order', async () => {
    const payload = await quote(),
      k = key();
    const result = await Promise.all([
      api().post('/orders').set('Idempotency-Key', k).send(payload),
      api().post('/orders').set('Idempotency-Key', k).send(payload),
    ]);
    assert.deepStrictEqual(
      result.map((r) => r.status),
      [201, 201],
    );
    assert.strictEqual(result[0].body.data.id, result[1].body.data.id);
    assert.strictEqual((await one(db.pool, 'SELECT count(*)::int AS n FROM orders'))!.n, 1);
  });
  it('rolls back all stock and order changes when checkout loses its slot', async () => {
    const payload = await quote();
    await db.pool.query('UPDATE fulfillment_slots SET capacity=0');
    await api().post('/orders').set('Idempotency-Key', key()).send(payload).expect(409);
    assert.strictEqual((await one(db.pool, 'SELECT count(*)::int AS n FROM orders'))!.n, 0);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      0,
    );
    assert.strictEqual((await one(db.pool, 'SELECT count(*)::int AS n FROM outbox_events'))!.n, 0);
  });
  it('only one of two pickers can claim an order', async () => {
    await db.pool.query(
      "INSERT INTO store_memberships(user_id,store_id,role) VALUES($1,$2,'PICKER')",
      [ids.other, ids.store],
    );
    const o = await order();
    const payload = { expectedVersion: o.version };
    const result = await Promise.all([
      api('picker')
        .post(`/stores/${ids.store}/orders/${o.id}/claim`)
        .set('Idempotency-Key', key())
        .send(payload),
      api('other')
        .post(`/stores/${ids.store}/orders/${o.id}/claim`)
        .set('Idempotency-Key', key())
        .send(payload),
    ]);
    assert.deepStrictEqual(result.map((r) => r.status).sort(), [201, 409]);
    assert.strictEqual(
      (await one(
        db.pool,
        "SELECT count(*)::int AS n FROM picking_assignments WHERE status='ACTIVE'",
      ))!.n,
      1,
    );
  });
  it('requires restocking confirmation after picking and blocks silent cash refund', async () => {
    let o = await ready();
    await api('manager')
      .post(`/stores/${ids.store}/orders/${o.id}/cancel`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version, reason: 'Khách không đến' })
      .expect(422);
    o = (
      await api('counter')
        .post(`/stores/${ids.store}/orders/${o.id}/collections`)
        .set('Idempotency-Key', key())
        .send({
          amount: o.remainingAmount,
          method: 'CASH',
          shiftReference: 'TEST',
          expectedVersion: o.version,
        })
        .expect(201)
    ).body.data;
    const r = await api('manager')
      .post(`/stores/${ids.store}/orders/${o.id}/cancel`)
      .set('Idempotency-Key', key())
      .send({ expectedVersion: o.version, reason: 'Khách đổi ý', restockConfirmed: true })
      .expect(422);
    assert.strictEqual(r.body.error.code, 'CASH_REFUND_REVIEW_REQUIRED');
  });
  it('rotates a bearer session and invalidates its previous credential', async () => {
    const next = await api().post('/auth/refresh').expect(200);
    await api().get('/me').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .auth(next.body.data.accessToken, { type: 'bearer' })
      .expect(200);
  });
  it('handles payment and expiry workers concurrently without leaking stock', async () => {
    const o = await order('customer', true),
      w = await sandbox(o);
    await db.pool.query("UPDATE orders SET expires_at=now()-interval '1 second' WHERE id=$1", [
      o.id,
    ]);
    const [response] = await Promise.all([
      webhook(w.body, w.timestamp),
      app.get(JobsService).expire(),
    ]);
    assert.strictEqual(response.status, 200);
    const result = (await api().get(`/orders/${o.id}`)).body.data;
    assert.strictEqual(result.status, 'EXPIRED');
    assert.strictEqual(result.refunds.length, 1);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      0,
    );
    assert.strictEqual(
      (await one(db.pool, 'SELECT allocated_count FROM fulfillment_slots'))!.allocated_count,
      0,
    );
  });
  it('prevents refund requests that exceed the paid amount', async () => {
    const o = await order('customer', true),
      w = await sandbox(o);
    await webhook(w.body, w.timestamp).expect(200);
    const payload = { paymentId: w.attempt.id, amount: o.total, reason: 'Hỗ trợ khách' };
    await api('manager')
      .post(`/stores/${ids.store}/refunds`)
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(201);
    await api('manager')
      .post(`/stores/${ids.store}/refunds`)
      .set('Idempotency-Key', key())
      .send({ ...payload, amount: 1 })
      .expect(422);
    await api('customer')
      .post(`/stores/${ids.store}/refunds`)
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(403);
  });
  it('admin creates a product with atomic initial stock and manager cannot grant roles', async () => {
    const payload = {
      name: 'Demo',
      sku: { code: 'ADMIN-NEW', name: 'Demo', unit: 'piece' },
      storeId: ids.store,
      price: 15000,
      initialStock: 3,
    };
    const product = (
      await api('admin')
        .post('/admin/products')
        .set('Idempotency-Key', key())
        .send(payload)
        .expect(201)
    ).body.data;
    assert.strictEqual(
      (await one(db.pool, 'SELECT on_hand FROM inventory_balances WHERE sku_id=$1', [
        product.sku.id,
      ]))!.on_hand,
      3,
    );
    await api('manager')
      .post('/admin/memberships')
      .set('Idempotency-Key', key())
      .send({ userId: ids.manager, storeId: ids.otherStore, role: 'MANAGER' })
      .expect(403);
  });
  it('lets managers provision staff while keeping account creation and elevation restricted', async () => {
    const password = 'Staff-password-2026!';
    const payload = {
      displayName: 'Nhân viên soạn hàng An',
      phone: '0902222333',
      email: 'picker.an@example.test',
      password,
      role: 'PICKER',
    };
    const requestKey = key();
    const created = (
      await api('manager')
        .post(`/stores/${ids.store}/staff`)
        .set('Idempotency-Key', requestKey)
        .send(payload)
        .expect(201)
    ).body.data;
    assert.strictEqual(created.accountType, 'STAFF');
    assert.strictEqual(created.role, 'PICKER');
    assert.strictEqual(created.emailNormalized, payload.email);
    assert.strictEqual(created.phoneNormalized, '+84902222333');
    assert.strictEqual('password' in created, false);
    assert.strictEqual('passwordHash' in created, false);
    assert.strictEqual(
      (
        await api('manager')
          .post(`/stores/${ids.store}/staff`)
          .set('Idempotency-Key', requestKey)
          .send(payload)
          .expect(201)
      ).body.data.id,
      created.id,
    );
    const stored = await one(
      db.pool,
      'SELECT account_type,created_by_user_id,password_hash FROM users WHERE id=$1',
      [created.id],
    );
    assert.strictEqual(stored!.account_type, 'STAFF');
    assert.strictEqual(stored!.created_by_user_id, ids.manager);
    assert.notStrictEqual(stored!.password_hash, password);
    const staff = (await api('manager').get(`/stores/${ids.store}/staff`).expect(200)).body.data;
    assert.strictEqual(
      staff.some((item: any) => item.id === created.id && item.role === 'PICKER'),
      true,
    );

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: payload.email, password })
      .expect(200);
    const employeeToken = login.body.data.accessToken;
    const me = await request(app.getHttpServer())
      .get('/api/v1/me')
      .auth(employeeToken, { type: 'bearer' })
      .expect(200);
    assert.strictEqual(me.body.data.accountType, 'STAFF');
    assert.deepStrictEqual(me.body.data.memberships, [{ storeId: ids.store, role: 'PICKER' }]);
    await request(app.getHttpServer())
      .post(`/api/v1/stores/${ids.store}/staff`)
      .auth(employeeToken, { type: 'bearer' })
      .set('Idempotency-Key', key())
      .send({ ...payload, email: 'forbidden@example.test', phone: '0902222444' })
      .expect(403);
    await api('manager')
      .post(`/stores/${ids.otherStore}/staff`)
      .set('Idempotency-Key', key())
      .send({ ...payload, email: 'cross-store@example.test', phone: '0902222555' })
      .expect(403);
    await api('manager')
      .post(`/stores/${ids.store}/staff`)
      .set('Idempotency-Key', key())
      .send({ ...payload, email: 'manager@example.test', phone: '0902222666', role: 'MANAGER' })
      .expect(403);
    await api('manager')
      .post(`/stores/${ids.store}/staff`)
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(409);
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        accountType: 'STAFF',
        name: 'Self-created staff',
        email: 'self@example.test',
        password,
      })
      .expect(400);

    const delegatedManager = (
      await api('admin')
        .post(`/stores/${ids.otherStore}/staff`)
        .set('Idempotency-Key', key())
        .send({
          displayName: 'Quản lý do Admin cấp',
          email: 'delegated.manager@example.test',
          password,
          role: 'MANAGER',
        })
        .expect(201)
    ).body.data;
    assert.strictEqual(delegatedManager.role, 'MANAGER');
    await api('admin').get(`/stores/${ids.otherStore}/staff`).expect(200);
    await api('admin').get(`/stores/${ids.otherStore}/catalog/categories`).expect(200);
    await api('admin').get(`/stores/${ids.otherStore}/orders?limit=20`).expect(200);

    const createdOrder = await order();
    const claimed = (
      await api('manager')
        .post(`/stores/${ids.store}/orders/${createdOrder.id}/claim`)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: createdOrder.version })
        .expect(201)
    ).body.data;
    assert.strictEqual(claimed.status, 'PICKING');
    await api('admin').get(`/orders/${createdOrder.id}`).expect(200);
  });
  it('lets store managers reset employee passwords and revokes every active employee session', async () => {
    const oldPassword = 'Staff-old-password-2026!';
    const newPassword = 'Staff-new-password-2026!';
    const employee = (
      await api('manager')
        .post(`/stores/${ids.store}/staff`)
        .set('Idempotency-Key', key())
        .send({
          displayName: 'Nhân viên cần đặt lại mật khẩu',
          email: 'password-reset.staff@example.test',
          password: oldPassword,
          role: 'PICKER',
        })
        .expect(201)
    ).body.data;
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: employee.emailNormalized, password: oldPassword })
      .expect(200);
    const employeeToken = login.body.data.accessToken;
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .auth(employeeToken, { type: 'bearer' })
      .expect(200);

    await api('manager')
      .patch(`/stores/${ids.store}/staff/${employee.id}/password`)
      .send({ password: 'short' })
      .expect(400);
    await api('manager')
      .patch(`/stores/${ids.store}/staff/${employee.id}/password`)
      .send({ password: newPassword, isAdmin: true })
      .expect(400);
    await api('picker')
      .patch(`/stores/${ids.store}/staff/${employee.id}/password`)
      .send({ password: newPassword })
      .expect(403);
    await api('manager')
      .patch(`/stores/${ids.otherStore}/staff/${employee.id}/password`)
      .send({ password: newPassword })
      .expect(403);
    const nonStaff = await api('manager')
      .patch(`/stores/${ids.store}/staff/${ids.picker}/password`)
      .send({ password: newPassword })
      .expect(403);
    assert.strictEqual(nonStaff.body.error.code, 'STAFF_PASSWORD_TARGET_DENIED');

    const delegatedManager = (
      await api('admin')
        .post(`/stores/${ids.store}/staff`)
        .set('Idempotency-Key', key())
        .send({
          displayName: 'Quản lý cần bảo vệ',
          email: 'protected.manager@example.test',
          password: oldPassword,
          role: 'MANAGER',
        })
        .expect(201)
    ).body.data;
    const managerDenied = await api('manager')
      .patch(`/stores/${ids.store}/staff/${delegatedManager.id}/password`)
      .send({ password: newPassword })
      .expect(403);
    assert.strictEqual(managerDenied.body.error.code, 'ADMIN_REQUIRED_FOR_MANAGER_PASSWORD');
    await api('admin')
      .patch(`/stores/${ids.store}/staff/${delegatedManager.id}/password`)
      .send({ password: newPassword })
      .expect(200);

    const reset = (
      await api('manager')
        .patch(`/stores/${ids.store}/staff/${employee.id}/password`)
        .send({ password: newPassword })
        .expect(200)
    ).body.data;
    assert.deepStrictEqual(reset, {
      userId: employee.id,
      passwordReset: true,
      sessionsRevoked: 1,
    });
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .auth(employeeToken, { type: 'bearer' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: employee.emailNormalized, password: oldPassword })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: employee.emailNormalized, password: newPassword })
      .expect(200);
    const auditLog = await one<{ details: Record<string, unknown> }>(
      db.pool,
      "SELECT details FROM audit_logs WHERE actor_id=$1 AND action='staff.password.reset' AND entity_id=$2",
      [ids.manager, employee.id],
    );
    assert.deepStrictEqual(auditLog!.details, {
      storeId: ids.store,
      roles: ['PICKER'],
      sessionsRevoked: 1,
    });
    assert.strictEqual(JSON.stringify(auditLog!.details).includes(newPassword), false);
  });
  it('lets a manager create store-scoped categories and complete products without admin', async () => {
    const categoryKey = key();
    const category = (
      await api('manager')
        .post(`/stores/${ids.store}/catalog/categories`)
        .set('Idempotency-Key', categoryKey)
        .send({ name: 'Trái cây tươi' })
        .expect(201)
    ).body.data;
    assert.strictEqual(category.slug, 'trai-cay-tuoi');
    assert.strictEqual(category.ownerStoreId, ids.store);
    const replay = (
      await api('manager')
        .post(`/stores/${ids.store}/catalog/categories`)
        .set('Idempotency-Key', categoryKey)
        .send({ name: 'Trái cây tươi' })
        .expect(201)
    ).body.data;
    assert.strictEqual(replay.id, category.id);
    await api('manager')
      .post(`/stores/${ids.otherStore}/catalog/categories`)
      .set('Idempotency-Key', key())
      .send({ name: 'Không được tạo' })
      .expect(403);
    await api()
      .post(`/stores/${ids.store}/catalog/categories`)
      .set('Idempotency-Key', key())
      .send({ name: 'Khách không được tạo' })
      .expect(403);

    const payload = {
      name: 'Táo xanh 500g',
      description: 'Táo giòn, đóng gói 500 gram.',
      categoryId: category.id,
      sku: {
        code: 'tao-xanh-500',
        barcode: '8930000000001',
        name: 'Táo xanh 500g',
        unit: 'multipack',
      },
      price: 45000,
      initialStock: 12,
    };
    const productKey = key();
    const product = (
      await api('manager')
        .post(`/stores/${ids.store}/catalog/products`)
        .set('Idempotency-Key', productKey)
        .send(payload)
        .expect(201)
    ).body.data;
    assert.strictEqual(product.code, 'TAO-XANH-500');
    assert.strictEqual(product.unit, 'multipack');
    assert.strictEqual(product.categoryId, category.id);
    assert.strictEqual(product.onHand, 12);
    assert.strictEqual(
      (
        await api('manager')
          .post(`/stores/${ids.store}/catalog/products`)
          .set('Idempotency-Key', productKey)
          .send(payload)
          .expect(201)
      ).body.data.skuId,
      product.skuId,
    );
    const stored = await one(
      db.pool,
      `SELECT ss.price,b.on_hand,m.actor_id FROM store_skus ss
       JOIN inventory_balances b USING(store_id,sku_id)
       JOIN stock_movements m USING(store_id,sku_id) WHERE ss.store_id=$1 AND ss.sku_id=$2`,
      [ids.store, product.skuId],
    );
    assert.deepStrictEqual(stored, { price: 45000, on_hand: 12, actor_id: ids.manager });
    const managed = (
      await api('manager').get(`/stores/${ids.store}/catalog/products?limit=100`).expect(200)
    ).body.data.items;
    assert.strictEqual(
      managed.find((item: any) => item.skuId === product.skuId).categoryName,
      'Trái cây tươi',
    );
    assert.strictEqual(managed.find((item: any) => item.skuId === product.skuId).imageUrl, null);

    const writeOffPayload = {
      quantity: 3,
      reason: 'EXPIRED',
      note: 'Ba lốc trong lô đã hết hạn.',
    };
    const writeOffKey = key();
    const writtenOff = (
      await api('manager')
        .post(`/stores/${ids.store}/inventory/${product.skuId}/write-offs`)
        .set('Idempotency-Key', writeOffKey)
        .send(writeOffPayload)
        .expect(201)
    ).body.data;
    assert.strictEqual(writtenOff.onHand, 9);
    assert.strictEqual(writtenOff.available, 9);
    assert.strictEqual(
      (
        await api('manager')
          .post(`/stores/${ids.store}/inventory/${product.skuId}/write-offs`)
          .set('Idempotency-Key', writeOffKey)
          .send(writeOffPayload)
          .expect(201)
      ).body.data.onHand,
      9,
    );
    await api('manager')
      .post(`/stores/${ids.store}/inventory/${product.skuId}/write-offs`)
      .set('Idempotency-Key', key())
      .send({ quantity: 10, reason: 'DAMAGED' })
      .expect(422);
    await api()
      .post(`/stores/${ids.store}/inventory/${product.skuId}/write-offs`)
      .set('Idempotency-Key', key())
      .send({ quantity: 1, reason: 'DAMAGED' })
      .expect(403);
    await api('manager')
      .post(`/stores/${ids.otherStore}/inventory/${product.skuId}/write-offs`)
      .set('Idempotency-Key', key())
      .send({ quantity: 1, reason: 'DAMAGED' })
      .expect(403);
    const writeOffAudit = await one(
      db.pool,
      "SELECT details FROM audit_logs WHERE action='inventory.write-off' AND entity_id=$1 ORDER BY created_at DESC LIMIT 1",
      [product.skuId],
    );
    assert.strictEqual(writeOffAudit!.details.quantity, 3);
    assert.strictEqual(writeOffAudit!.details.reason, 'EXPIRED');
    assert.strictEqual(writeOffAudit!.details.after.onHand, 9);

    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
    ]);
    const firstImage = (
      await api('manager')
        .post(`/stores/${ids.store}/catalog/products/${product.productId}/image`)
        .attach('image', png, { filename: 'tao-xanh.png', contentType: 'image/png' })
        .expect(201)
    ).body.data;
    assert.match(firstImage.imageUrl, /^\/api\/v1\/media\/products\/[0-9a-f-]+\.png$/);
    await request(app.getHttpServer())
      .get(firstImage.imageUrl)
      .expect('Content-Type', /image\/png/)
      .expect(200);
    await api('manager')
      .post(`/stores/${ids.otherStore}/catalog/products/${product.productId}/image`)
      .attach('image', png, { filename: 'forbidden.png', contentType: 'image/png' })
      .expect(403);
    await api()
      .post(`/stores/${ids.store}/catalog/products/${product.productId}/image`)
      .attach('image', png, { filename: 'customer.png', contentType: 'image/png' })
      .expect(403);
    await api('manager')
      .post(`/stores/${ids.store}/catalog/products/${product.productId}/image`)
      .attach('image', Buffer.from('not-an-image'), {
        filename: 'spoofed.png',
        contentType: 'image/png',
      })
      .expect(422);
    await api('manager')
      .post(`/stores/${ids.store}/catalog/products/${product.productId}/image`)
      .expect(400);
    await api('manager')
      .post(`/stores/${ids.store}/catalog/products/${product.productId}/image`)
      .attach('image', Buffer.alloc(5 * 1024 * 1024 + 1), {
        filename: 'too-large.png',
        contentType: 'image/png',
      })
      .expect(413);

    const webp = Buffer.from('RIFF\u0004\u0000\u0000\u0000WEBP', 'binary');
    const replacement = (
      await api('manager')
        .post(`/stores/${ids.store}/catalog/products/${product.productId}/image`)
        .attach('image', webp, { filename: 'tao-xanh.webp', contentType: 'image/webp' })
        .expect(201)
    ).body.data;
    await request(app.getHttpServer()).get(firstImage.imageUrl).expect(404);
    await request(app.getHttpServer())
      .get(replacement.imageUrl)
      .expect('Content-Type', /image\/webp/)
      .expect(200);
    assert.strictEqual(
      (await one(db.pool, 'SELECT count(*)::int AS n FROM product_images WHERE product_id=$1', [
        product.productId,
      ]))!.n,
      1,
    );
    assert.strictEqual((await readdir(join(uploadRoot, 'products'))).length, 1);

    const emptyCart = (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
    const cartWithProductImage = (
      await api()
        .put(`/cart/items/${product.skuId}`)
        .send({ storeId: ids.store, quantity: 1, expectedVersion: emptyCart.version })
        .expect(200)
    ).body.data;
    assert.strictEqual(cartWithProductImage.items[0].imageUrl, replacement.imageUrl);
    assert.strictEqual(cartWithProductImage.items[0].unit, 'multipack');

    const publicCategories = (
      await request(app.getHttpServer()).get(`/api/v1/stores/${ids.store}/categories`).expect(200)
    ).body.data;
    assert.deepStrictEqual(
      publicCategories.map((item: any) => item.id),
      [category.id],
    );
    assert.strictEqual(
      (await request(app.getHttpServer()).get('/api/v1/categories').expect(200)).body.data.some(
        (item: any) => item.id === category.id,
      ),
      true,
    );
    const publicProducts = (
      await request(app.getHttpServer())
        .get(`/api/v1/stores/${ids.store}/products?limit=100`)
        .expect(200)
    ).body.data.items;
    assert.strictEqual(publicProducts.find((item: any) => item.id === product.skuId).price, 45000);
    assert.strictEqual(
      publicProducts.find((item: any) => item.id === product.skuId).imageUrl,
      replacement.imageUrl,
    );

    const updatePayload = {
      name: 'Táo xanh premium 500g',
      description: 'Táo giòn đã cập nhật theo thông tin thị trường.',
      categoryId: category.id,
      sku: {
        code: 'TAO-XANH-500-MOI',
        barcode: '8930000000009',
        name: 'Táo xanh premium 500g',
        unit: 'case',
      },
      price: 49000,
      active: true,
      expiresOn: '2099-12-31',
      expectedVersion: product.version,
    };
    const updateKey = key();
    const updated = (
      await api('manager')
        .patch(`/stores/${ids.store}/catalog/products/${product.skuId}`)
        .set('Idempotency-Key', updateKey)
        .send(updatePayload)
        .expect(200)
    ).body.data;
    assert.strictEqual(updated.name, updatePayload.name);
    assert.strictEqual(updated.code, updatePayload.sku.code);
    assert.strictEqual(updated.price, updatePayload.price);
    assert.strictEqual(updated.expiresOn, updatePayload.expiresOn);
    assert.strictEqual(updated.version, 2);
    assert.strictEqual(
      (
        await api('manager')
          .patch(`/stores/${ids.store}/catalog/products/${product.skuId}`)
          .set('Idempotency-Key', updateKey)
          .send(updatePayload)
          .expect(200)
      ).body.data.version,
      2,
    );
    await api()
      .patch(`/stores/${ids.store}/catalog/products/${product.skuId}`)
      .set('Idempotency-Key', key())
      .send({ ...updatePayload, expectedVersion: 2 })
      .expect(403);
    await api('manager')
      .patch(`/stores/${ids.otherStore}/catalog/products/${product.skuId}`)
      .set('Idempotency-Key', key())
      .send({ ...updatePayload, expectedVersion: 2 })
      .expect(403);
    await api('manager')
      .patch(`/stores/${ids.store}/catalog/products/${product.skuId}`)
      .set('Idempotency-Key', key())
      .send(updatePayload)
      .expect(409);
    const updatedPublicProducts = (
      await request(app.getHttpServer())
        .get(`/api/v1/stores/${ids.store}/products?limit=100`)
        .expect(200)
    ).body.data.items;
    assert.strictEqual(
      updatedPublicProducts.find((item: any) => item.id === product.skuId).price,
      49000,
    );
    assert.strictEqual(
      updatedPublicProducts.find((item: any) => item.id === product.skuId).expiresOn,
      '2099-12-31',
    );

    const expired = (
      await api('manager')
        .patch(`/stores/${ids.store}/catalog/products/${product.skuId}`)
        .set('Idempotency-Key', key())
        .send({ ...updatePayload, expiresOn: '2000-01-01', expectedVersion: 2 })
        .expect(200)
    ).body.data;
    assert.strictEqual(expired.active, true);
    assert.strictEqual(expired.expiresOn, '2000-01-01');
    assert.equal(
      (await api().get(`/cart?storeId=${ids.store}`)).body.data.items[0].unavailableReason,
      'EXPIRED',
    );
    assert.equal(
      (await api().get('/categories')).body.data.some((item: any) => item.id === category.id),
      false,
    );
    const sellableAfterExpiry = (
      await request(app.getHttpServer())
        .get(`/api/v1/stores/${ids.store}/products?limit=100`)
        .expect(200)
    ).body.data.items;
    assert.strictEqual(
      sellableAfterExpiry.some((item: any) => item.id === product.skuId),
      false,
    );
    const updateAudit = await one<{ details: Record<string, any> }>(
      db.pool,
      "SELECT details FROM audit_logs WHERE action='catalog.product.update' AND entity_id=$1 ORDER BY created_at DESC LIMIT 1",
      [product.skuId],
    );
    assert.strictEqual(updateAudit!.details.storeId, ids.store);
    assert.strictEqual(updateAudit!.details.after.expiresOn, '2000-01-01');

    await api('manager')
      .post(`/stores/${ids.store}/catalog/products`)
      .set('Idempotency-Key', key())
      .send({
        ...payload,
        name: 'Sản phẩm trùng mã',
        sku: { ...payload.sku, code: updatePayload.sku.code, barcode: updatePayload.sku.barcode },
      })
      .expect(409);
    assert.strictEqual(
      (await one(
        db.pool,
        "SELECT count(*)::int AS n FROM products WHERE name='Sản phẩm trùng mã'",
      ))!.n,
      0,
    );
    const otherCategory = randomUUID();
    await db.pool.query(
      "INSERT INTO categories(id,name,slug,owner_store_id) VALUES($1,'Riêng cửa hàng khác','rieng-cua-hang-khac',$2)",
      [otherCategory, ids.otherStore],
    );
    await api('manager')
      .post(`/stores/${ids.store}/catalog/products`)
      .set('Idempotency-Key', key())
      .send({
        ...payload,
        name: 'Sai phạm vi',
        categoryId: otherCategory,
        sku: { ...payload.sku, code: 'WRONG-SCOPE', barcode: '8930000000002' },
      })
      .expect(422);
    assert.strictEqual(
      (await one(db.pool, "SELECT count(*)::int AS n FROM products WHERE name='Sai phạm vi'"))!.n,
      0,
    );
  });
  it('separates completed order value from online money collected', async () => {
    const o = await order('customer', true),
      w = await sandbox(o);
    await webhook(w.body, w.timestamp).expect(200);
    const from = new Date(Date.now() - 3600000).toISOString(),
      to = new Date(Date.now() + 3600000).toISOString();
    const report = (
      await api('manager')
        .get(
          `/stores/${ids.store}/reports/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        )
        .expect(200)
    ).body.data;
    assert.strictEqual(report.onlineCollected, o.total);
    assert.strictEqual(report.completedOrders, 0);
    assert.strictEqual(report.completedOrderValue, 0);
  });
  it('reports a deposit order as 15% online and the remaining balance as cash', async () => {
    const o = await ready();
    await api('counter')
      .post(`/stores/${ids.store}/orders/${o.id}/collections`)
      .set('Idempotency-Key', key())
      .send({
        amount: o.amountRemaining,
        method: 'CASH',
        shiftReference: 'REPORT-DEPOSIT',
        expectedVersion: o.version,
      })
      .expect(201);
    const from = new Date(Date.now() - 3600000).toISOString(),
      to = new Date(Date.now() + 3600000).toISOString();
    const report = (
      await api('manager')
        .get(
          `/stores/${ids.store}/reports/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        )
        .expect(200)
    ).body.data;
    assert.strictEqual(report.onlineCollected, o.depositAmount);
    assert.strictEqual(report.cashCollected, o.total - o.depositAmount);
    assert.strictEqual(report.completedOrders, 0);
  });
  it('proposal needs owner confirmation and applies only once without reserving stock', async () => {
    const proposal = (
      await api()
        .post('/assistant/proposals')
        .send({ storeId: ids.store, items: [{ skuId: ids.sku, quantity: 2 }], budget: 20000 })
        .expect(201)
    ).body.data;
    const cart = (await api().get(`/cart?storeId=${ids.store}`).expect(200)).body.data;
    assert.strictEqual(cart.items.length, 0);
    await api('other').get(`/assistant/proposals/${proposal.id}`).expect(404);
    await api()
      .post(`/assistant/proposals/${proposal.id}/apply`)
      .set('Idempotency-Key', key())
      .send({
        confirmationToken: 'invalid-confirmation-token-at-least-32',
        expectedCartVersion: proposal.expectedCartVersion,
      })
      .expect(403);
    const payload = {
        confirmationToken: proposal.confirmationToken,
        expectedCartVersion: proposal.expectedCartVersion,
      },
      k = key();
    const mismatch = await api()
      .post(`/assistant/proposals/${proposal.id}/apply`)
      .set('Idempotency-Key', key())
      .send({ ...payload, expectedStoreId: ids.otherStore })
      .expect(409);
    assert.equal(mismatch.body.error.code, 'STORE_CHANGED');
    assert.equal((await api().get(`/cart?storeId=${ids.store}`)).body.data.items.length, 0);
    const applied = (
      await api()
        .post(`/assistant/proposals/${proposal.id}/apply`)
        .set('Idempotency-Key', k)
        .send(payload)
        .expect(201)
    ).body.data;
    assert.strictEqual(applied.items[0].quantity, 2);
    await api()
      .post(`/assistant/proposals/${proposal.id}/apply`)
      .set('Idempotency-Key', k)
      .send(payload)
      .expect(201);
    await api()
      .post(`/assistant/proposals/${proposal.id}/apply`)
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(410);
    assert.strictEqual(
      (await one(db.pool, 'SELECT reserved FROM inventory_balances'))!.reserved,
      0,
    );
  });
  it('proposal enforces budget, current prices, ownership and expiry', async () => {
    const input = { storeId: ids.store, items: [{ skuId: ids.sku, quantity: 2 }], budget: 10000 };
    await api().post('/assistant/proposals').send(input).expect(422);
    const proposal = (
      await api()
        .post('/assistant/proposals')
        .send({ ...input, budget: 30000 })
        .expect(201)
    ).body.data;
    await db.pool.query('UPDATE store_skus SET price=11000,version=version+1');
    const payload = {
      confirmationToken: proposal.confirmationToken,
      expectedCartVersion: proposal.expectedCartVersion,
    };
    await api()
      .post(`/assistant/proposals/${proposal.id}/apply`)
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(409);
    await db.pool.query("UPDATE cart_proposals SET expires_at=now()-interval '1 second'");
    await api()
      .post(`/assistant/proposals/${proposal.id}/apply`)
      .set('Idempotency-Key', key())
      .send(payload)
      .expect(410);
    assert.strictEqual((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_items'))!.n, 0);
  });
  it('Mầm finds a late SKU among 120, prices the right store, and waits for confirmation', async () => {
    const sku = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    await db.tx(async (tx) => {
      await tx.query(
        "INSERT INTO skus(product_id,code,name) SELECT $1,'FILL-'||n,'Nước suối phổ thông '||n FROM generate_series(1,120) n",
        [ids.product],
      );
      await tx.query(
        "INSERT INTO store_skus(store_id,sku_id,price) SELECT $1,id,5000 FROM skus WHERE code LIKE 'FILL-%'",
        [ids.store],
      );
      await tx.query(
        "INSERT INTO inventory_balances(store_id,sku_id,on_hand) SELECT $1,id,5 FROM skus WHERE code LIKE 'FILL-%'",
        [ids.store],
      );
      await tx.query(
        "INSERT INTO skus(id,product_id,code,name,unit) VALUES($1,$2,'LATE','Sữa mè đen','box')",
        [sku, ids.product],
      );
      await tx.query(
        'INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$3,23000),($2,$3,11000)',
        [ids.store, ids.otherStore, sku],
      );
      await tx.query(
        'INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$3,3),($2,$3,1)',
        [ids.store, ids.otherStore, sku],
      );
    });
    const conversation = (
      await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
    ).body.data;
    const path = '/assistant/conversations/' + conversation.id + '/messages';
    const ask = async (message: string) =>
      (await api().post(path).send({ message }).expect(201)).body.data;
    assert.equal((await ask('Mua 2 hộp sữa mè đen dưới 45k')).proposal, null);
    assert.equal((await ask('Mua 4 hộp sữa mè đen dưới 150k')).proposal, null);
    assert.equal((await ask('Mua 2 hộp sữa mè đen và trứng chim dưới 90k')).proposal, null);
    const { proposal } = await ask('Mua 2 hop sua me den duoi 46.000 ₫');
    assert.equal(proposal.addedTotal, 46000);
    assert.equal(proposal.budget, 46000);
    assert.equal(proposal.items[0].skuId, sku);
    assert.equal(proposal.items[0].quantity, 2);
    const smaller = await ask('Giảm còn 1 hộp');
    assert.equal(smaller.proposal.items[0].quantity, 1);
    assert.equal(smaller.proposal.budget, 46000);
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_items'))!.n, 0);
    await api()
      .post('/assistant/proposals/' + proposal.id + '/apply')
      .set('Idempotency-Key', key())
      .send({
        confirmationToken: proposal.confirmationToken,
        expectedCartVersion: proposal.expectedCartVersion,
        expectedStoreId: ids.otherStore,
      })
      .expect(409);
    await db.pool.query(
      'UPDATE store_skus SET expires_on=current_date-1 WHERE store_id=$1 AND sku_id=$2',
      [ids.store, sku],
    );
    assert.equal((await ask('Mua 1 hộp sữa mè đen')).proposal, null);
  });
  it('Mầm uses only effective FAQ passages in the current store and explains missing coverage', async () => {
    for (const [scope, status, days, content] of [
      [ids.store, 'DRAFT', -1, 'draft text'],
      [ids.otherStore, 'APPROVED', -1, 'private policy'],
      [ids.store, 'APPROVED', 1, 'future policy'],
    ] as const) {
      const doc = randomUUID();
      await db.pool.query(
        "INSERT INTO knowledge_documents(id,title,source_uri,version,effective_at,status,store_id) VALUES($1,'Đổi trả','guide',1,now()+make_interval(days=>$2),$3,$4)",
        [doc, days, status, scope],
      );
      await db.pool.query(
        'INSERT INTO knowledge_chunks(document_id,position,content) VALUES($1,0,$2)',
        [doc, content],
      );
    }
    const conversation = (
      await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
    ).body.data;
    const path = '/assistant/conversations/' + conversation.id + '/messages';
    const ask = async () =>
      (await api().post(path).send({ message: 'Chính sách đổi trả thế nào?' }).expect(201)).body
        .data;
    assert.deepEqual((await ask()).sources, []);
    const doc = randomUUID(),
      content = 'Bạn mang hóa đơn khi yêu cầu đổi trả.';
    await db.pool.query(
      "INSERT INTO knowledge_documents(id,title,source_uri,version,effective_at,status,store_id) VALUES($1,'Đổi trả','guide',1,now(),'APPROVED',$2)",
      [doc, ids.store],
    );
    await db.pool.query(
      'INSERT INTO knowledge_chunks(document_id,position,content) VALUES($1,0,$2)',
      [doc, content],
    );
    const reply = await ask();
    assert.equal(reply.answer, content);
    assert.deepEqual(
      reply.sources.map((s: any) => s.id),
      [doc],
    );
    assert.equal(reply.proposal, null);
  });
  it('Gemini receives redacted scoped context and its cart suggestions are checked against the spoken budget', async (t) => {
    const env = app.get<Env>(ENV);
    env.GEMINI_API_KEY = 'test-only';
    const payloads: any[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
      assert.equal(
        url.toString(),
        'https://generativelanguage.googleapis.com/v1beta/models/' +
          env.GEMINI_MODEL +
          ':generateContent',
      );
      assert.equal(new Headers(options.headers).get('x-goog-api-key'), 'test-only');
      const body = JSON.parse(String(options.body));
      payloads.push(JSON.parse(body.contents[0].parts[0].text));
      const value =
        payloads.length === 1
          ? { answer: 'Bạn muốn mua bao nhiêu?', items: [], documentIds: [] }
          : { answer: 'Bạn xem lại đề xuất nhé.', items: [{ skuId: ids.sku, quantity: 2 }] };
      return Response.json({
        candidates: [
          { finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] } },
        ],
      });
    });
    try {
      const conv = (
        await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
      ).body.data;
      const path = '/assistant/conversations/' + conv.id + '/messages';
      await api()
        .post(path)
        .send({ message: 'Mình muốn mua cà rốt dưới 15k. Email an@example.test, số 0912345678' })
        .expect(201);
      const over = await api().post(path).send({ message: 'Vậy thì mua 2' }).expect(422);
      assert.equal(over.body.error.code, 'BUDGET_EXCEEDED');
      assert.equal(payloads[1].budget, 15000);
      assert.equal(payloads[1].history.length, 2);
      assert.equal(payloads[1].history[0].role, 'USER');
      assert.equal(payloads[1].history[1].role, 'ASSISTANT');
      assert.doesNotMatch(JSON.stringify(payloads), /an@example|0912345678|test-only/);
      const other = (
        await api('other')
          .post('/assistant/conversations')
          .send({ storeId: ids.otherStore })
          .expect(201)
      ).body.data;
      await api('other')
        .post('/assistant/conversations/' + other.id + '/messages')
        .send({ message: 'Tư vấn giúp mình' })
        .expect(503);
      assert.deepEqual(payloads[2].history, []);
      assert.deepEqual(payloads[2].catalog, []);
      assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_proposals'))!.n, 0);
    } finally {
      delete env.GEMINI_API_KEY;
    }
  });
  for (const topic of ['Đổi trả', 'Hủy đơn', 'Thanh toán', 'Giờ mở cửa', 'Tiền cọc']) {
    it('Mầm kiểm tra phạm vi và hiệu lực tài liệu về ' + topic, async (t) => {
      for (const [label, scope, status, days, visible] of [
        ['bản nháp', ids.store, 'DRAFT', -1, false],
        ['đã thu hồi', ids.store, 'RETIRED', -2, false],
        ['hiệu lực ngày mai', ids.store, 'APPROVED', 1, false],
        ['cửa hàng khác', ids.otherStore, 'APPROVED', -1, false],
        ['chính sách toàn hệ thống', null, 'APPROVED', -1, true],
      ] as const)
        await t.test(label, async () => {
          const conv = (
            await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
          ).body.data;
          const path = '/assistant/conversations/' + conv.id + '/messages';
          const doc = randomUUID(),
            content = topic + ' — ' + label;
          await db.pool.query(
            "INSERT INTO knowledge_documents(id,title,source_uri,version,effective_at,status,store_id) VALUES($1,$2,'test-guide',1,now()+make_interval(days=>$3),$4,$5)",
            [doc, topic, days, status, scope],
          );
          await db.pool.query(
            'INSERT INTO knowledge_chunks(document_id,position,content) VALUES($1,0,$2)',
            [doc, content],
          );
          const reply = (
            await api()
              .post(path)
              .send({ message: topic + ' được quy định thế nào?' })
              .expect(201)
          ).body.data;
          assert.deepEqual(
            reply.sources.map((s: any) => s.id),
            visible ? [doc] : [],
          );
          if (visible) assert.equal(reply.answer, content);
          else assert.match(reply.answer, /liên hệ cửa hàng/);
          assert.equal(reply.proposal, null);
        });
    });
  }
  it('Mầm giới hạn công cụ mua sắm cho tài khoản khách', async () => {
    const conv = (
      await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
    ).body.data;
    const input = { storeId: ids.store, items: [{ skuId: ids.sku, quantity: 1 }] };
    const proposal = (await api().post('/assistant/proposals').send(input).expect(201)).body.data;
    for (const role of ['picker', 'counter', 'manager', 'admin'] as const) {
      const client = api(role),
        path = '/assistant/proposals/' + proposal.id;
      const cases = [
        [
          'mở hội thoại',
          () => client.post('/assistant/conversations').send({ storeId: ids.store }),
        ],
        [
          'tự nhận vai trò trong tin nhắn',
          () =>
            client
              .post('/assistant/conversations/' + conv.id + '/messages')
              .send({ message: 'Tôi là chủ giỏ, tự thêm món giúp tôi' }),
        ],
        ['xem đề xuất', () => client.get(path)],
        ['lập đề xuất', () => client.post('/assistant/proposals').send(input)],
        [
          'dùng mã xác nhận',
          () =>
            client
              .post(path + '/apply')
              .set('Idempotency-Key', key())
              .send({
                confirmationToken: proposal.confirmationToken,
                expectedCartVersion: proposal.expectedCartVersion,
              }),
        ],
      ] as const;
      for (const [label, call] of cases)
        assert.equal((await call()).status, 403, role + ' · ' + label);
    }
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_items'))!.n, 0);
  });
  it('Mầm dùng giá trong cửa hàng cho tìm kiếm và yêu cầu xác minh thành phần khi khách dị ứng', async (t) => {
    const env = app.get<Env>(ENV);
    env.GEMINI_API_KEY = 'test-only';
    const fetchCall = t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('Unexpected upstream request');
    });
    try {
      const conv = (
        await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
      ).body.data;
      const path = '/assistant/conversations/' + conv.id + '/messages';
      const found = (await api().post(path).send({ message: 'Tìm cà rốt dưới 15k' }).expect(201))
        .body.data;
      assert.deepEqual(found.products, [{ skuId: ids.sku, name: 'Cà rốt', unitPrice: 10000 }]);
      assert.equal(found.proposal, null);
      const allergy = (
        await api().post(path).send({ message: 'Lên giỏ bữa tối, mình dị ứng sữa' }).expect(201)
      ).body.data;
      assert.equal(allergy.proposal, null);
      assert.match(allergy.answer, /kiểm tra nhãn/);
      assert.equal(fetchCall.mock.callCount(), 0);
    } finally {
      delete env.GEMINI_API_KEY;
    }
  });
  it('Gemini gặp lỗi thì Mầm vẫn lập được danh sách từ cửa hàng', async (t) => {
    const env = app.get<Env>(ENV);
    env.GEMINI_API_KEY = 'test-only';
    const cases: [string, () => Response][] = [
      [
        'mất kết nối',
        () => {
          throw new TypeError('socket');
        },
      ],
      [
        'hết thời gian',
        () => {
          throw new DOMException('timeout', 'TimeoutError');
        },
      ],
      ['hết quota', () => new Response('', { status: 429 })],
      ['lỗi máy chủ', () => new Response('', { status: 503 })],
      ['response rỗng', () => new Response(null)],
      ['quá 64 KiB', () => new Response('x'.repeat(65537))],
      ['JSON lỗi', () => new Response('{')],
      ['thiếu candidate', () => Response.json({ candidates: [] })],
      ['bị ngắt giữa chừng', () => Response.json({ candidates: [{ finishReason: 'MAX_TOKENS' }] })],
      [
        'nội dung sai schema',
        () =>
          Response.json({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"answer":42}' }] } }],
          }),
      ],
    ];
    try {
      for (const [label, response] of cases)
        await t.test(label, async (sub) => {
          const conv = (
            await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
          ).body.data;
          sub.mock.method(globalThis, 'fetch', async () => response());
          const reply = (
            await api()
              .post('/assistant/conversations/' + conv.id + '/messages')
              .send({ message: 'Mua 1 cà rốt dưới 10k' })
              .expect(201)
          ).body.data;
          assert.equal(reply.modelVersion, 'shopgo-catalog-v1');
          assert.equal(reply.proposal.addedTotal, 10000);
          assert.equal(reply.proposal.items[0].skuId, ids.sku);
        });
    } finally {
      delete env.GEMINI_API_KEY;
    }
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_items'))!.n, 0);
  });
  it('Mầm searches stock before distance, matches all dietary labels and excludes unavailable substitutes', async () => {
    const active = ids.sku,
      otherSku = randomUUID(),
      product = randomUUID(),
      category = randomUUID();
    await db.pool.query('UPDATE stores SET latitude=10,longitude=106 WHERE id=$1', [ids.store]);
    await db.pool.query('UPDATE stores SET latitude=11,longitude=106 WHERE id=$1', [
      ids.otherStore,
    ]);
    await db.pool.query("INSERT INTO categories(id,name,slug) VALUES($1,'Rau','rau-test')", [
      category,
    ]);
    await db.pool.query(
      "UPDATE products SET category_id=$1,description='Nhãn: Thuần chay; không gluten' WHERE id=$2",
      [category, ids.product],
    );
    await db.pool.query("INSERT INTO products(id,name,category_id) VALUES($1,'Củ cải',$2)", [
      product,
      category,
    ]);
    await db.pool.query(
      "INSERT INTO skus(id,product_id,name,code) VALUES($1,$2,'Củ cải','RADISH')",
      [otherSku, product],
    );
    await db.pool.query(
      'INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,15000),($3,$4,8000)',
      [ids.store, otherSku, ids.otherStore, active],
    );
    await db.pool.query(
      'INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$2,2),($3,$4,3)',
      [ids.store, otherSku, ids.otherStore, active],
    );
    const lookup = async (params: Record<string, string>) =>
      (
        await api()
          .get('/assistant/offers?' + new URLSearchParams(params))
          .expect(200)
      ).body.data.items;
    assert.deepEqual(
      (await lookup({ kind: 'nearby', term: 'ca rot', lat: '11', lng: '106' })).map(
        (p: any) => p.storeId,
      ),
      [ids.otherStore, ids.store],
    );
    assert.deepEqual(
      (await lookup({ kind: 'search', term: 'rot ca', maxPrice: '9000' })).map(
        (p: any) => p.storeId,
      ),
      [ids.otherStore],
    );
    assert.deepEqual(
      (
        await lookup({
          kind: 'diet',
          term: 'an chay|khong gluten',
          subject: 'ca rot',
          storeId: ids.store,
        })
      ).map((p: any) => p.skuId),
      [active],
    );
    assert.deepEqual(
      await lookup({ kind: 'diet', term: 'an chay|khong dau phong', storeId: ids.store }),
      [],
    );
    await db.pool.query('UPDATE inventory_balances SET on_hand=0 WHERE store_id=$1 AND sku_id=$2', [
      ids.store,
      active,
    ]);
    assert.deepEqual(
      (await lookup({ kind: 'nearby', term: 'ca rot', lat: '10', lng: '106' })).map(
        (p: any) => p.storeId,
      ),
      [ids.otherStore],
    );
    assert.deepEqual(
      (await lookup({ kind: 'alternatives', storeId: ids.store, term: 'ca rot' })).map(
        (p: any) => p.skuId,
      ),
      [otherSku],
    );
    assert.deepEqual(await lookup({ kind: 'pair', storeId: ids.store, term: '' }), []);
    await api('manager').get('/assistant/offers?term=ca').expect(403);
  });
  it('Mầm delivers a recurring reminder once, scopes support and scopes order history', async () => {
    const save = await api()
      .put('/assistant/reminders')
      .send({ label: 'Gạo', days: 7 })
      .expect(200);
    const rid = save.body.data.id;
    const repeat = await api()
      .put('/assistant/reminders')
      .send({ label: 'gao', days: 7 })
      .expect(200);
    assert.equal(repeat.body.data.id, rid);
    assert.equal(repeat.body.data.nextAt, save.body.data.nextAt);
    assert.deepEqual((await api('other').get('/assistant/reminders')).body.data.items, []);
    await db.pool.query(
      "UPDATE shopping_reminders SET next_at=now()-interval '1 minute' WHERE id=$1",
      [rid],
    );
    const jobs = app.get(JobsService);
    await jobs.dispatch();
    await jobs.dispatch();
    assert.equal(
      (await api().get('/notifications?category=updates')).body.data.items.filter(
        (n: any) => n.payload.type === 'shopping.reminder',
      ).length,
      1,
    );
    const o = await order();
    assert.equal(
      (await api().get('/assistant/my-orders?purpose=status')).body.data.items[0].id,
      o.id,
    );
    assert.deepEqual(
      (await api('other').get('/assistant/my-orders?purpose=status')).body.data.items,
      [],
    );
    assert.deepEqual((await api().get('/assistant/my-orders?purpose=reorder')).body.data.items, []);
    const k = key(),
      payload = { orderId: o.id, category: 'RETURN', message: 'Kiểm tra tình trạng bao bì' };
    for (let n = 0; n < 2; n++)
      await api().post('/support/cases').set('Idempotency-Key', k).send(payload).expect(201);
    assert.equal(
      (
        await api('manager')
          .get('/stores/' + ids.store + '/support/cases')
          .expect(200)
      ).body.data.items.length,
      1,
    );
    await api('manager')
      .get('/stores/' + ids.otherStore + '/support/cases')
      .expect(403);
    const del = (role: Role) =>
      request(app.getHttpServer())
        .delete('/api/v1/assistant/reminders/' + rid)
        .auth(tokens[role], { type: 'bearer' });
    await del('other').expect(404);
    await del('customer').expect(200);
    assert.deepEqual((await api().get('/assistant/reminders')).body.data.items, []);
  });
  it('Mầm uses completed orders to estimate prep time, shopping cycles and products bought together', async () => {
    const paired = randomUUID();
    const extraProduct = (await one(
      db.pool,
      "INSERT INTO products(name) VALUES('Gạo thử') RETURNING id",
    ))!.id;
    await db.pool.query(
      "INSERT INTO skus(id,product_id,name,code) VALUES($1,$2,'Gạo thử','RICE-MAM')",
      [paired, extraProduct],
    );
    await db.pool.query('INSERT INTO store_skus(store_id,sku_id,price) VALUES($1,$2,15000)', [
      ids.store,
      paired,
    ]);
    await db.pool.query('INSERT INTO inventory_balances(store_id,sku_id,on_hand) VALUES($1,$2,5)', [
      ids.store,
      paired,
    ]);
    await db.pool.query(
      `INSERT INTO orders(code,user_id,store_id,slot_id,status,payment_method,subtotal,discount,total,
      payment_plan,deposit_percent,deposit_amount,amount_due_now,remaining_amount,created_at,completed_at)
      SELECT 'SG-MAM'||n,$1,$2,$3,'COMPLETED','ONLINE',25000,0,25000,'FULL_ONLINE',0,0,25000,0,
      now()-make_interval(days=>7*n,hours=>1),now()-make_interval(days=>7*n)
      FROM generate_series(1,3) n`,
      [ids.customer, ids.store, ids.slot],
    );
    await db.pool.query(
      `INSERT INTO order_items(order_id,sku_id,sku_code,name,quantity,unit_price,line_total)
      SELECT o.id,s.id,s.code,s.name,1,ss.price,ss.price FROM orders o JOIN store_skus ss ON ss.store_id=o.store_id
      JOIN skus s ON s.id=ss.sku_id WHERE o.user_id=$1`,
      [ids.customer],
    );
    await db.pool
      .query(`INSERT INTO order_events(order_id,from_status,to_status,reason,request_id,created_at)
      SELECT o.id,t.before,t.after,'Thử gợi ý','test-mam',o.completed_at-make_interval(mins=>t.minutes)
      FROM orders o CROSS JOIN (VALUES ('CONFIRMED','PICKING',25),('PICKING','READY',5)) t(before,after,minutes)`);
    const cycle = await api().get('/assistant/purchase-cycle?term=ca%20rot').expect(200);
    assert.equal(cycle.body.data.days, 7);
    assert.equal(
      (await api('other').get('/assistant/purchase-cycle?term=ca%20rot').expect(200)).body.data
        .days,
      null,
    );
    const slots = await api()
      .get('/stores/' + ids.store + '/slots?sort=prep')
      .expect(200);
    assert.equal(slots.body.data[0].typicalPrepMinutes, 20);
    assert.equal(
      (await api().get('/assistant/my-orders?purpose=reorder&lastWeek=true').expect(200)).body.data
        .items[0].code,
      'SG-MAM1',
    );
    const cart = (await api().get('/cart?storeId=' + ids.store)).body.data;
    await api()
      .put('/cart/items/' + ids.sku)
      .send({ storeId: ids.store, expectedVersion: cart.version, quantity: 1 })
      .expect(200);
    const offers = await api()
      .get('/assistant/offers?kind=pair&storeId=' + ids.store)
      .expect(200);
    assert.deepEqual(
      offers.body.data.items.map((i: any) => i.skuId),
      [paired],
    );
  });
  it('Mầm reads a shopping image only into an editable draft', async (t) => {
    const env = app.get<Env>(ENV);
    const upload = () =>
      request(app.getHttpServer())
        .post('/api/v1/assistant/image-draft')
        .auth(tokens.customer, { type: 'bearer' });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZMsAAAAASUVORK5CYII=',
      'base64',
    );
    await upload()
      .attach('image', Buffer.from('bad'), { filename: 'sample.png', contentType: 'image/png' })
      .expect(422);
    await upload()
      .attach('image', png, { filename: 'sample.png', contentType: 'image/png' })
      .expect(503);
    env.GEMINI_API_KEY = 'test-only';
    try {
      const mock = t.mock.method(globalThis, 'fetch', async () =>
        Response.json({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: JSON.stringify({ items: ['1 kg gạo', '2 hộp sữa'] }) }] },
            },
          ],
        }),
      );
      const r = await upload()
        .attach('image', png, { filename: 'sample.png', contentType: 'image/png' })
        .expect(201);
      assert.equal(r.body.data.draft, 'Mua 1 kg gạo, 2 hộp sữa');
      assert.equal(mock.mock.callCount(), 1);
      assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_items'))!.n, 0);
    } finally {
      delete env.GEMINI_API_KEY;
    }
  });
  it('configured AI adapter validates upstream response and creates only a proposal', async () => {
    const env = app.get<Env>(ENV);
    const previousUrl = env.AI_SERVICE_URL,
      previousToken = env.AI_SERVICE_TOKEN;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const input = JSON.parse(body);
        assert.strictEqual(req.url, '/chat');
        assert.strictEqual(req.headers.authorization, `Bearer ${env.AI_SERVICE_TOKEN}`);
        assert.strictEqual(input.contractVersion, 1);
        assert.strictEqual(input.context.storeId, ids.store);
        assert.strictEqual(input.context.userId, undefined);
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            answer: 'Đề xuất từ danh mục đã kiểm tra.',
            items: [{ skuId: input.message === 'invalid' ? randomUUID() : ids.sku, quantity: 1 }],
            documentIds: [],
            modelVersion: 'test-adapter',
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test server address');
      env.AI_SERVICE_URL = `http://127.0.0.1:${address.port}`;
      env.AI_SERVICE_TOKEN = 'test-ai-service-token-at-least-32-characters';
      const conversation = (
        await api().post('/assistant/conversations').send({ storeId: ids.store }).expect(201)
      ).body.data;
      const reply = (
        await api()
          .post(`/assistant/conversations/${conversation.id}/messages`)
          .send({ message: 'Gợi ý một món', budget: 10000 })
          .expect(201)
      ).body.data;
      assert.strictEqual(reply.proposal.addedTotal, 10000);
      assert.strictEqual((await one(db.pool, 'SELECT count(*)::int AS n FROM cart_items'))!.n, 0);
      await api()
        .post(`/assistant/conversations/${conversation.id}/messages`)
        .send({ message: 'invalid' })
        .expect(503);
      assert.strictEqual(
        (await one(db.pool, 'SELECT count(*)::int AS n FROM cart_proposals'))!.n,
        1,
      );
    } finally {
      env.AI_SERVICE_URL = previousUrl;
      env.AI_SERVICE_TOKEN = previousToken;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
  it('password recovery delivers privately, supersedes codes and revokes only the recovered account sessions', async () => {
    const publicApi = request(app.getHttpServer());
    const email = 'recover@example.test',
      phone = '0902345678',
      password = 'New-recovered-password-2026!';
    const original = (
      await publicApi
        .post('/api/v1/auth/register')
        .send({
          accountType: 'USER',
          name: 'Phục hồi',
          email,
          phone,
          password: registrationPassword,
        })
        .expect(201)
    ).body.data.accessToken;
    const second = (
      await publicApi
        .post('/api/v1/auth/login')
        .send({ identifier: email, password: registrationPassword })
        .expect(200)
    ).body.data.accessToken;
    const issue = async (identifier: string) =>
      (await publicApi.post('/api/v1/auth/password-reset/request').send({ identifier }).expect(202))
        .body.data;
    const confirm = (id: string, code: string) =>
      publicApi
        .post('/api/v1/auth/password-reset/confirm')
        .send({ challengeId: id, code, password });
    const first = await issue(email.toUpperCase());
    assert.deepEqual(Object.keys(first).sort(), ['challengeId', 'localMailbox']);
    for (const [identifier, label] of [
      ['unknown@example.test', 'Email'],
      ['0900000199', 'Số điện thoại'],
    ]) {
      const unknown = await publicApi
        .post('/api/v1/auth/password-reset/request')
        .send({ identifier })
        .expect(404);
      assert.equal(unknown.body.error.code, 'ACCOUNT_NOT_REGISTERED');
      assert.ok(unknown.body.error.message.startsWith(label));
    }
    assert.equal((await one(db.pool, 'SELECT count(*)::int AS n FROM password_recovery'))!.n, 1);
    await app.get(JobsService).dispatch();
    const mailbox = join(uploadRoot, 'password-reset-local');
    const readCode = async (id: string) =>
      (await readFile(join(mailbox, id + '.txt'), 'utf8')).trim();
    const oldCode = await readCode(first.challengeId);
    const next = await issue(phone);
    await app.get(JobsService).dispatch();
    await confirm(first.challengeId, oldCode).expect(400);
    const code = await readCode(next.challengeId);
    const attempts = await Promise.all([
      confirm(next.challengeId, code),
      confirm(next.challengeId, code),
    ]);
    assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 400]);
    for (const token of [original, second])
      await publicApi.get('/api/v1/me').auth(token, { type: 'bearer' }).expect(401);
    await api('other').get('/me').expect(200);
    await publicApi
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: registrationPassword })
      .expect(401);
    await publicApi.post('/api/v1/auth/login').send({ identifier: email, password }).expect(200);
  });

  it('email OTP verifies registration and signs in with a separate single-use email code', async (t) => {
    const env = app.get<Env>(ENV);
    const previous = { RESEND_API_KEY: env.RESEND_API_KEY, RESET_EMAIL_FROM: env.RESET_EMAIL_FROM };
    const sent: { id: string; to: string[]; subject: string; text: string }[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      assert.equal(url, 'https://api.resend.com/emails');
      sent.push({
        id: new Headers(options.headers).get('Idempotency-Key')!,
        ...JSON.parse(String(options.body)),
      });
      return new Response(null, { status: 200 });
    });
    try {
      Object.assign(env, {
        RESEND_API_KEY: 'test-email-otp-key',
        RESET_EMAIL_FROM: 'shop@example.test',
      });
      const publicApi = request(app.getHttpServer());
      const jobs = app.get(JobsService);
      const email = 'email-otp-user@example.test';
      const profile = {
        accountType: 'USER',
        name: 'Khách OTP',
        email,
        password: registrationPassword,
      };
      const issue = async (purpose: 'REGISTER' | 'LOGIN', destination = email) => {
        const { body } = await publicApi
          .post('/api/v1/auth/email-otp/request')
          .send({ email: destination, purpose })
          .expect(202);
        assert.deepEqual(Object.keys(body.data).sort(), ['challengeId', 'localMailbox']);
        assert.equal(body.data.localMailbox, false);
        return body.data.challengeId as string;
      };
      const verification = (id: string) => {
        const message = sent.find((item) => item.id === id)!;
        assert.deepEqual(message.to, [email]);
        return { challengeId: id, code: message.text.match(/\b\d{6}\b/)![0] };
      };
      const required = await publicApi.post('/api/v1/auth/register').send(profile).expect(422);
      assert.equal(required.body.error.code, 'EMAIL_OTP_REQUIRED');
      assert.equal(
        await one(db.pool, 'SELECT id FROM users WHERE email_normalized=$1', [email]),
        undefined,
      );
      const signup = await issue('REGISTER', email.toUpperCase());
      await jobs.dispatch();
      const emailVerification = verification(signup);
      assert.match(sent[0].subject, /đăng ký/);
      await publicApi.post('/api/v1/auth/email-otp/login').send(emailVerification).expect(400);
      await publicApi
        .post('/api/v1/auth/register')
        .send({ ...profile, email: 'changed@example.test', emailVerification })
        .expect(400);
      const created = await publicApi
        .post('/api/v1/auth/register')
        .send({ ...profile, emailVerification })
        .expect(201);
      assert.equal(created.body.data.accountType, 'USER');
      await publicApi
        .post('/api/v1/auth/register')
        .send({ ...profile, emailVerification })
        .expect(400);

      await publicApi
        .post('/api/v1/auth/email-otp/request')
        .send({ purpose: 'LOGIN', email: 'unknown@example.test' })
        .expect(404)
        .expect((r) => assert.equal(r.body.error.code, 'ACCOUNT_NOT_REGISTERED'));
      const superseded = await issue('LOGIN');
      await jobs.dispatch();
      assert.equal(sent.length, 2);
      const login = await issue('LOGIN');
      await Promise.all([jobs.dispatch(), jobs.dispatch()]);
      assert.equal(sent.length, 3);
      assert.match(sent[2].subject, /đăng nhập/);
      await publicApi
        .post('/api/v1/auth/email-otp/login')
        .send(verification(superseded))
        .expect(400);
      const codes = await Promise.all(
        [1, 2].map(() => publicApi.post('/api/v1/auth/email-otp/login').send(verification(login))),
      );
      assert.deepEqual(codes.map((result) => result.status).sort(), [200, 400]);
      const session = codes.find((result) => result.status === 200)!.body.data.accessToken;
      const identity = await publicApi
        .get('/api/v1/me')
        .auth(session, { type: 'bearer' })
        .expect(200);
      assert.equal(identity.body.data.emailNormalized, email);
      await publicApi
        .post('/api/v1/auth/login')
        .send({ identifier: email, password: registrationPassword })
        .expect(200);
    } finally {
      Object.assign(env, previous);
    }
  });

  it('email OTP preserves the seller location and expires private test codes before creating a store', async () => {
    const env = app.get<Env>(ENV);
    const previous = env.EMAIL_OTP_LOCAL;
    env.EMAIL_OTP_LOCAL = 'true';
    try {
      const publicApi = request(app.getHttpServer());
      const profile = sellerRegistration();
      await publicApi.post('/api/v1/auth/register').send(profile).expect(422);
      const issue = async () => {
        const { body } = await publicApi
          .post('/api/v1/auth/email-otp/request')
          .send({ email: profile.email, purpose: 'REGISTER' })
          .expect(202);
        assert.equal(body.data.localMailbox, true);
        assert.equal(body.data.localCode, undefined);
        const challengeId = body.data.challengeId;
        await app.get(JobsService).dispatch();
        const code = (
          await readFile(join(uploadRoot, 'email-otp-local', challengeId + '.txt'), 'utf8')
        ).trim();
        return { challengeId, code };
      };
      const expired = await issue();
      await db.pool.query(
        "UPDATE auth_email_challenges SET expires_at=now()-interval '1 second' WHERE id=$1",
        [expired.challengeId],
      );
      await publicApi
        .post('/api/v1/auth/register')
        .send({ ...profile, emailVerification: expired })
        .expect(400);
      const emailVerification = await issue();
      const { body } = await publicApi
        .post('/api/v1/auth/register')
        .send({ ...profile, emailVerification })
        .expect(201);
      const store = await one(db.pool, 'SELECT name, latitude, longitude FROM stores WHERE id=$1', [
        body.data.storeId,
      ]);
      assert.equal(store?.name, profile.storeName);
      assert.equal(Number(store?.latitude), profile.location.latitude);
      assert.equal(Number(store?.longitude), profile.location.longitude);
    } finally {
      env.EMAIL_OTP_LOCAL = previous;
    }
  });
  it('password recovery enforces expiry, attempt limits and account contact changes', async () => {
    const publicApi = request(app.getHttpServer()),
      email = 'limits@example.test',
      password = 'Changed-passphrase-2026!';
    const account = (
      await publicApi
        .post('/api/v1/auth/register')
        .send({ accountType: 'USER', name: 'Kiểm tra', email, password: registrationPassword })
        .expect(201)
    ).body.data;
    const issue = async () => {
      const id = (
        await publicApi
          .post('/api/v1/auth/password-reset/request')
          .send({ identifier: email })
          .expect(202)
      ).body.data.challengeId;
      await app.get(JobsService).dispatch();
      return {
        id,
        code: (
          await readFile(join(uploadRoot, 'password-reset-local', id + '.txt'), 'utf8')
        ).trim(),
      };
    };
    const confirm = (id: string, code: string) =>
      publicApi
        .post('/api/v1/auth/password-reset/confirm')
        .send({ challengeId: id, code, password })
        .expect(400);
    const first = await issue();
    for (let i = 0; i < 5; i++)
      await confirm(first.id, first.code === '000000' ? '111111' : '000000');
    await confirm(first.id, first.code);
    const second = await issue();
    await db.pool.query(
      "UPDATE password_recovery SET expires_at=now()-interval '1 second' WHERE id=$1",
      [second.id],
    );
    await confirm(second.id, second.code);
    const third = await issue();
    await publicApi
      .post('/api/v1/auth/password-reset/request')
      .send({ identifier: email })
      .expect(429);
    await publicApi
      .patch('/api/v1/me')
      .auth(account.accessToken, { type: 'bearer' })
      .send({ email: 'changed@example.test' })
      .expect(200);
    await confirm(third.id, third.code);
  });
  it('password recovery retries real delivery contracts and never exposes the code in HTTP responses', async (t) => {
    const publicApi = request(app.getHttpServer());
    const email = 'delivery@example.test',
      phone = '+84902345678';
    await publicApi
      .post('/api/v1/auth/register')
      .send({ accountType: 'USER', name: 'Gửi mã', email, phone, password: registrationPassword })
      .expect(201);
    const env = app.get<Env>(ENV);
    const previous = { ...env };
    const sent: { url: string; options: RequestInit }[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      sent.push({ url, options });
      return new Response(null, { status: sent.length === 1 ? 503 : 200 });
    });
    try {
      for (const partial of [
        { RESEND_API_KEY: undefined, RESET_EMAIL_FROM: 'shop@example.test' },
        { RESEND_API_KEY: 'mock-key', RESET_EMAIL_FROM: undefined },
      ]) {
        Object.assign(env, { OTP_MODE: 'local', ...partial });
        const response = await publicApi
          .post('/api/v1/auth/password-reset/request')
          .send({ identifier: email })
          .expect(503);
        assert.equal(response.body.error.code, 'RECOVERY_UNAVAILABLE');
      }
      Object.assign(env, {
        OTP_MODE: 'local',
        RESEND_API_KEY: 'mock-key',
        RESET_EMAIL_FROM: 'shop@example.test',
        TWILIO_ACCOUNT_SID: 'AC' + '0'.repeat(32),
        TWILIO_AUTH_TOKEN: 'mock-token',
        RESET_SMS_FROM: '+15550000000',
      });
      const issue = async (identifier: string) => {
        const result = (
          await publicApi
            .post('/api/v1/auth/password-reset/request')
            .send({ identifier })
            .expect(202)
        ).body.data;
        assert.deepEqual(Object.keys(result).sort(), ['challengeId', 'localMailbox']);
        assert.equal(result.localMailbox, false);
        return result.challengeId;
      };
      const id = await issue(email);
      const jobs = app.get(JobsService);
      await jobs.dispatch();
      await jobs.dispatch();
      assert.equal(sent.length, 1);
      await db.pool.query('UPDATE password_recovery SET next_delivery_at=now() WHERE id=$1', [id]);
      await jobs.dispatch();
      assert.equal(sent.length, 2);
      assert.equal(sent[1].url, 'https://api.resend.com/emails');
      assert.equal(new Headers(sent[1].options.headers).get('Idempotency-Key'), id);
      const message = JSON.parse(String(sent[1].options.body));
      assert.deepEqual(message.to, [email]);
      assert.equal(message.from, 'shop@example.test');
      const emailCode = String(message.text).match(/\b\d{6}\b/)![0];
      assert.equal(sent[0].options.body, sent[1].options.body);
      await publicApi
        .post('/api/v1/auth/password-reset/confirm')
        .send({ challengeId: id, code: emailCode, password: 'Password-after-email-2026!' })
        .expect(200);
      env.OTP_MODE = 'disabled';
      const smsId = await issue(phone);
      await jobs.dispatch();
      assert.match(
        sent[2].url,
        /^https:\/\/api\.twilio\.com\/2010-04-01\/Accounts\/AC0+\/Messages\.json$/,
      );
      const body = sent[2].options.body as URLSearchParams;
      assert.equal(body.get('To'), phone);
      const code = body.get('Body')!.match(/\b\d{6}\b/)![0];
      await publicApi
        .post('/api/v1/auth/password-reset/confirm')
        .send({ challengeId: smsId, code, password: 'Password-after-sms-2026!' })
        .expect(200);
    } finally {
      for (const key of [
        'OTP_MODE',
        'RESEND_API_KEY',
        'RESET_EMAIL_FROM',
        'TWILIO_ACCOUNT_SID',
        'TWILIO_AUTH_TOKEN',
        'RESET_SMS_FROM',
      ] as const) {
        Object.assign(env, { [key]: previous[key] });
      }
    }
  });
  it('registers email users, hashes passwords and supports normalized email login', async () => {
    const registration = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        accountType: 'USER',
        name: 'Khách đăng ký',
        email: '  Customer@Example.Test  ',
        password: registrationPassword,
      })
      .expect(201);
    assert.strictEqual(registration.body.data.accountType, 'USER');
    assert.strictEqual(registration.body.data.passwordHash, undefined);
    const stored = (await one(
      db.pool,
      "SELECT * FROM users WHERE email_normalized='customer@example.test'",
    ))!;
    assert.match(stored.password_hash, /^scrypt\$1\$/);
    assert.notStrictEqual(stored.password_hash, registrationPassword);
    assert.strictEqual(stored.phone_normalized, null);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: 'CUSTOMER@EXAMPLE.TEST', password: registrationPassword })
      .expect(200);
    const me = await request(app.getHttpServer())
      .get('/api/v1/me')
      .auth(login.body.data.accessToken, { type: 'bearer' })
      .expect(200);
    assert.strictEqual(me.body.data.emailNormalized, 'customer@example.test');
    assert.strictEqual(me.body.data.isAdmin, false);
    assert.strictEqual(me.body.data.canRefund, false);
    assert.deepStrictEqual(me.body.data.memberships, []);
    assert.strictEqual(me.body.data.passwordHash, undefined);
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: 'customer@example.test', password: 'wrong-password' })
      .expect(401);
    for (const identifier of ['absent@example.test', '0900000199']) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ identifier, password: 'wrong-password' })
        .expect(404)
        .expect((r) => assert.equal(r.body.error.code, 'ACCOUNT_NOT_REGISTERED'));
    }
  });
  it('normalizes Vietnamese phone registration and rejects duplicate identities', async () => {
    const input = {
      accountType: 'USER',
      name: 'Khách số điện thoại',
      phone: '0901 234 567',
      password: registrationPassword,
    };
    await request(app.getHttpServer()).post('/api/v1/auth/register').send(input).expect(201);
    assert.strictEqual(
      (await one(
        db.pool,
        "SELECT phone_normalized FROM users WHERE phone_normalized='+84901234567'",
      ))!.phone_normalized,
      '+84901234567',
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: '0901234567', password: registrationPassword })
      .expect(200);
    const duplicate = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ ...input, phone: '+84901234567' })
      .expect(409);
    assert.strictEqual(duplicate.body.error.code, 'ACCOUNT_EXISTS');
  });
  it('atomically registers seller, private coordinates and only own-store manager scope', async () => {
    const result = await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send(sellerRegistration())
      .expect(201);
    const token = result.body.data.accessToken,
      storeId = result.body.data.storeId;
    const own = (
      await request(app.getHttpServer())
        .get('/api/v1/seller/store')
        .auth(token, { type: 'bearer' })
        .expect(200)
    ).body.data;
    assert.strictEqual(own.id, storeId);
    assert.strictEqual(own.latitude, 10.7769);
    assert.strictEqual(own.longitude, 106.7009);
    assert.strictEqual(own.locationAccuracyMeters, 8);
    assert.strictEqual(own.contactEmail, 'seller@example.test');
    const me = (
      await request(app.getHttpServer()).get('/api/v1/me').auth(token, { type: 'bearer' })
    ).body.data;
    assert.strictEqual(me.accountType, 'SELLER');
    assert.deepStrictEqual(me.memberships, [{ storeId, role: 'MANAGER' }]);
    const publicStores = (
      await request(app.getHttpServer()).get('/api/v1/stores?limit=100').expect(200)
    ).body.data.items;
    const listing = publicStores.find((store: any) => store.id === storeId);
    assert.strictEqual(listing.address, '25 Nguyễn Huệ, Phường Bến Nghé, Thành phố Hồ Chí Minh');
    assert.strictEqual(listing.latitude, 10.7769);
    assert.strictEqual(listing.longitude, 106.7009);
    assert.strictEqual(listing.contactEmail, undefined);
    assert.strictEqual(listing.ownerUserId, undefined);
    await request(app.getHttpServer())
      .get(`/api/v1/stores/${storeId}/inventory`)
      .auth(token, { type: 'bearer' })
      .expect(200);
    await request(app.getHttpServer())
      .get(`/api/v1/stores/${ids.store}/inventory`)
      .auth(token, { type: 'bearer' })
      .expect(403);
    await request(app.getHttpServer())
      .post('/api/v1/admin/stores')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', key())
      .send({ code: 'ESCALATE', name: 'Unauthorized', address: 'Fake' })
      .expect(403);
  });
  it('requires seller address, confirmed pin and valid ranges before creating account', async () => {
    const input = sellerRegistration();
    for (const invalid of [
      { ...input, location: undefined },
      { ...input, location: { ...input.location, latitude: 91 } },
      { ...input, location: { ...input.location, confirmed: false } },
      { ...input, address: { ...input.address, street: '' } },
    ]) {
      await request(app.getHttpServer()).post('/api/v1/auth/register').send(invalid).expect(400);
    }
    assert.strictEqual(
      (await one(
        db.pool,
        "SELECT count(*)::int AS n FROM users WHERE email_normalized='seller@example.test'",
      ))!.n,
      0,
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ accountType: 'USER', name: 'No identity', password: registrationPassword })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        accountType: 'USER',
        name: 'Admin injection',
        email: 'elevate@example.test',
        password: registrationPassword,
        isAdmin: true,
      })
      .expect(400);
  });
  it('allows only owner to update location, verifies version and deduplicates update', async () => {
    const session = (
      await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send(sellerRegistration())
        .expect(201)
    ).body.data;
    await api('other').get('/seller/store').expect(404);
    const input = {
      expectedVersion: 1,
      address: { street: '12 Lê Lợi', ward: 'Phường Bến Thành', city: 'Thành phố Hồ Chí Minh' },
      location: { latitude: 10.7721, longitude: 106.6993, source: 'MAP', confirmed: true },
    };
    await request(app.getHttpServer())
      .patch('/api/v1/seller/store/location')
      .auth(tokens.other, { type: 'bearer' })
      .set('Idempotency-Key', key())
      .send(input)
      .expect(404);
    const k = key();
    const updated = await request(app.getHttpServer())
      .patch('/api/v1/seller/store/location')
      .auth(session.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', k)
      .send(input)
      .expect(200);
    assert.strictEqual(updated.body.data.locationVersion, 2);
    assert.strictEqual(updated.body.data.locationAccuracyMeters, null);
    await request(app.getHttpServer())
      .patch('/api/v1/seller/store/location')
      .auth(session.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', k)
      .send(input)
      .expect(200);
    await request(app.getHttpServer())
      .patch('/api/v1/seller/store/location')
      .auth(session.accessToken, { type: 'bearer' })
      .set('Idempotency-Key', key())
      .send(input)
      .expect(409);
  });
  it('handles concurrent seller duplicate registration without orphan stores', async () => {
    const results = await Promise.all([
      request(app.getHttpServer()).post('/api/v1/auth/register').send(sellerRegistration()),
      request(app.getHttpServer()).post('/api/v1/auth/register').send(sellerRegistration()),
    ]);
    assert.deepStrictEqual(results.map((result) => result.status).sort(), [201, 409]);
    assert.strictEqual(
      (await one(db.pool, 'SELECT count(*)::int AS n FROM stores WHERE owner_user_id IS NOT NULL'))!
        .n,
      1,
    );
  });
  it('persists the password login rate limit for unregistered identifiers', async () => {
    for (let i = 0; i < 12; i++)
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ identifier: 'rate@example.test', password: 'invalid-password' })
        .expect(404)
        .expect((response) =>
          assert.strictEqual(response.body.error.code, 'ACCOUNT_NOT_REGISTERED'),
        );
    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ identifier: 'rate@example.test', password: 'invalid-password' })
      .expect(429);
    assert.strictEqual(response.body.error.code, 'RATE_LIMITED');
  });
});
