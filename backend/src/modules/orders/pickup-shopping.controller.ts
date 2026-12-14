import { Body, Controller, Get, Headers, Inject, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Actor, CurrentActor } from '../../common/context';
import { id, parse, uuid, version } from '../../common/validation';
import { PickupShoppingService } from './pickup-shopping.service';
import { SubstitutionService } from './substitution.service';

@Controller()
export class PickupShoppingController {
  constructor(
    @Inject(PickupShoppingService) private readonly shopping: PickupShoppingService,
    @Inject(SubstitutionService) private readonly substitutions: SubstitutionService,
  ) {}
  @Put('orders/:orderId/arrival') arrive(@CurrentActor() a: Actor, @Param('orderId') o: string) {
    return this.shopping.arrive(a, id(o));
  }
  @Get('stores/:storeId/pickup/arrivals') queue(
    @CurrentActor() a: Actor,
    @Param('storeId') s: string,
  ) {
    return this.shopping.queue(a, id(s));
  }
  @Get('orders/:orderId/reorder') preview(@CurrentActor() a: Actor, @Param('orderId') o: string) {
    return this.shopping.reorderPreview(a, id(o));
  }
  @Post('orders/:orderId/reorder') reorder(
    @CurrentActor() a: Actor,
    @Param('orderId') o: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: string | undefined,
  ) {
    return this.shopping.reorder(
      a,
      id(o),
      parse(
        z
          .object({
            cartId: uuid,
            cartVersion: version,
            items: z
              .array(
                z
                  .object({
                    skuId: uuid,
                    quantity: z.number().int().min(1).max(1000),
                    price: z.number().int().nonnegative(),
                  })
                  .strict(),
              )
              .min(1),
          })
          .strict(),
        b,
      ),
      k,
    );
  }
  @Post('stores/:storeId/orders/:orderId/substitutions') propose(
    @CurrentActor() a: Actor,
    @Param('storeId') s: string,
    @Param('orderId') o: string,
    @Body() b: unknown,
    @Headers('idempotency-key') k: string | undefined,
  ) {
    return this.substitutions.propose(
      a,
      id(s),
      id(o),
      parse(
        z
          .object({
            itemId: uuid,
            skuId: uuid,
            quantity: z.number().int().min(1).max(1000),
            expectedVersion: version,
          })
          .strict(),
        b,
      ),
      k,
    );
  }
  @Put('stores/:storeId/orders/:orderId/substitutions/:pid/withdraw') withdraw(
    @CurrentActor() a: Actor,
    @Param('storeId') s: string,
    @Param('orderId') o: string,
    @Param('pid') pid: string,
  ) {
    return this.substitutions.decide(a, id(o), id(pid), 'WITHDRAWN', id(s));
  }
  @Put('orders/:orderId/substitutions/:pid') decide(
    @CurrentActor() a: Actor,
    @Param('orderId') o: string,
    @Param('pid') pid: string,
    @Body() b: unknown,
  ) {
    const input = parse(z.object({ decision: z.enum(['ACCEPTED', 'DECLINED']) }).strict(), b);
    return this.substitutions.decide(a, id(o), id(pid), input.decision);
  }
}
