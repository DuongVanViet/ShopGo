import { Body, Controller, Get, Headers, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor } from '../../common/context';
import { id, money, parse, uuid, version } from '../../common/validation';
import { StoreOperations } from './store-operations.service';

const label = z.string().trim().min(1).max(100);
export const bagsSchema = z
  .array(
    z
      .object({
        kind: z.enum(['AMBIENT', 'CHILLED', 'FROZEN']),
        quantity: z.number().int().min(1).max(999),
        location: label,
      })
      .strict(),
  )
  .min(1)
  .max(20);
const shelf = z
  .object({ zone: label, aisle: label, bin: label, expectedVersion: version })
  .strict();
const lot = z
  .object({
    code: z.string().trim().min(1).max(40),
    expiresOn: z.string().date(),
    quantity: z.number().int().min(1).max(1000000),
    salePrice: money.positive().nullable(),
    source: z.enum(['RECEIPT', 'ON_HAND']),
  })
  .strict();
export type LotInput = z.infer<typeof lot>;
export type ShelfInput = z.infer<typeof shelf>;
@Controller('stores/:store/work')
export class StoreOperationsController {
  constructor(@Inject(StoreOperations) private readonly ops: StoreOperations) {}
  @Get('queue') queue(@CurrentActor() a: Actor, @Param('store') s: string, @Query() q: unknown) {
    const input = parse(
      z
        .object({
          group: z.enum(['ALL', 'SOON', 'LATER', 'PICKING', 'READY']).default('ALL'),
          cursor: uuid.optional(),
        })
        .strict(),
      q,
    );
    return this.ops.queue(a, id(s), input.group, input.cursor);
  }
  @Get('stock/:sku') stock(
    @CurrentActor() a: Actor,
    @Param('store') s: string,
    @Param('sku') k: string,
  ) {
    return this.ops.stock(a, id(s), id(k));
  }
  @Put('stock/:sku/shelf') shelf(
    @CurrentActor() a: Actor,
    @Param('store') s: string,
    @Param('sku') k: string,
    @Body() b: unknown,
  ) {
    return this.ops.shelf(a, id(s), id(k), parse(shelf, b));
  }
  @Post('stock/:sku/lots') receive(
    @CurrentActor() a: Actor,
    @Param('store') s: string,
    @Param('sku') k: string,
    @Body() b: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.ops.receive(a, id(s), id(k), parse(lot, b), key);
  }
  @Put('stock/:sku/lot-price') price(
    @CurrentActor() a: Actor,
    @Param('store') s: string,
    @Param('sku') k: string,
    @Body() b: unknown,
  ) {
    const input = parse(
      z.object({ salePrice: money.positive().nullable(), expectedVersion: version }).strict(),
      b,
    );
    return this.ops.lotPrice(a, id(s), id(k), input.salePrice, input.expectedVersion);
  }
  @Get('issues') issues(@CurrentActor() a: Actor, @Param('store') s: string, @Query() q: unknown) {
    const input = parse(
      z
        .object({
          cursor: uuid.optional(),
          status: z.enum(['PENDING', 'APPROVED', 'DISMISSED']).default('PENDING'),
        })
        .strict(),
      q,
    );
    return this.ops.issues(a, id(s), input.status, input.cursor);
  }
  @Get('issues/:issue/photo') photo(
    @CurrentActor() a: Actor,
    @Param('store') s: string,
    @Param('issue') i: string,
  ) {
    return this.ops.photo(a, id(s), id(i));
  }
  @Put('issues/:issue') review(
    @CurrentActor() a: Actor,
    @Param('store') s: string,
    @Param('issue') i: string,
    @Body() b: unknown,
  ) {
    const input = parse(
      z
        .object({
          decision: z.enum(['APPROVED', 'DISMISSED']),
          expectedVersion: version,
          recount: z.number().int().min(0).max(1000000000).optional(),
        })
        .strict(),
      b,
    );
    return this.ops.review(a, id(s), id(i), input);
  }
  @Get('shift') shift(@CurrentActor() a: Actor, @Param('store') s: string) {
    return this.ops.shift(a, id(s));
  }
  @Post('shift') close(
    @CurrentActor() a: Actor,
    @Param('store') s: string,
    @Body() b: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    const input = parse(
      z.object({ previousId: uuid.nullable(), note: z.string().trim().max(1000) }).strict(),
      b,
    );
    return this.ops.close(a, id(s), input, key);
  }
}
