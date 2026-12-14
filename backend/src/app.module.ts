import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Db } from './database/db';
import { ENV, loadEnv } from './config/env';
import { AuthGuard } from './modules/auth/auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { AuthController } from './modules/auth/auth.controller';
import {
  CatalogController,
  ProductDiscoveryController,
} from './modules/catalog/catalog.controller';
import { CatalogService } from './modules/catalog/catalog.service';
import { FavoritesController } from './modules/catalog/favorites.controller';
import { FavoritesService } from './modules/catalog/favorites.service';
import { CartController } from './modules/cart/cart.controller';
import { CartService } from './modules/cart/cart.service';
import { OrdersController } from './modules/orders/orders.controller';
import { OrdersService } from './modules/orders/orders.service';
import { FulfillmentController } from './modules/fulfillment/fulfillment.controller';
import { FulfillmentService } from './modules/fulfillment/fulfillment.service';
import { StoreOperationsController } from './modules/fulfillment/store-operations.controller';
import { StoreOperations } from './modules/fulfillment/store-operations.service';
import { PaymentsController } from './modules/payments/payments.controller';
import { PaymentsService } from './modules/payments/payments.service';
import { InventoryController } from './modules/inventory/inventory.controller';
import { InventoryService } from './modules/inventory/inventory.service';
import { ManagementController } from './modules/stores/management.controller';
import { ManagementService } from './modules/stores/management.service';
import { SellerController } from './modules/stores/seller.controller';
import { SupportController } from './modules/notifications/support.controller';
import { AiController } from './modules/ai-gateway/ai.controller';
import { CustomerToolsController } from './modules/ai-gateway/customer-tools.controller';
import { AiService } from './modules/ai-gateway/ai.service';
import { HealthController } from './health.controller';
import { JobsService } from './jobs/jobs.service';
import { PromotionsController } from './modules/promotions/promotions.controller';
import { PromotionsService } from './modules/promotions/promotions.service';
import { StoreReviewsController } from './modules/stores/store-reviews.controller';
import { StoreReviewsService } from './modules/stores/store-reviews.service';
import { StoreChatController } from './modules/chat/store-chat.controller';
import { StoreChatService } from './modules/chat/store-chat.service';
import { PickupShoppingService } from './modules/orders/pickup-shopping.service';
import { PickupShoppingController } from './modules/orders/pickup-shopping.controller';
import { SubstitutionService } from './modules/orders/substitution.service';
import { StockAlertsController } from './modules/catalog/stock-alerts.controller';
import { PasswordRecoveryService } from './modules/auth/password-recovery.service';
import { EmailOtpService } from './modules/auth/email-otp.service';

@Global()
@Module({ providers: [{ provide: ENV, useFactory: loadEnv }, Db], exports: [ENV, Db] })
class InfrastructureModule {}
@Module({
  controllers: [AuthController],
  providers: [AuthService, PasswordRecoveryService, EmailOtpService],
  exports: [AuthService, PasswordRecoveryService, EmailOtpService],
})
class AuthModule {}
@Module({
  controllers: [
    CatalogController,
    ProductDiscoveryController,
    FavoritesController,
    StockAlertsController,
  ],
  providers: [CatalogService, FavoritesService],
  exports: [CatalogService],
})
class CatalogModule {}
@Module({ controllers: [CartController], providers: [CartService], exports: [CartService] })
class CartModule {}
@Module({
  imports: [CartModule],
  controllers: [OrdersController, StoreReviewsController, PickupShoppingController],
  providers: [OrdersService, StoreReviewsService, PickupShoppingService, SubstitutionService],
})
class OrdersModule {}
@Module({ controllers: [StoreChatController], providers: [StoreChatService] })
class StoreChatModule {}
@Module({
  controllers: [FulfillmentController, StoreOperationsController],
  providers: [FulfillmentService, StoreOperations],
})
class FulfillmentModule {}
@Module({ controllers: [PaymentsController], providers: [PaymentsService] })
class PaymentsModule {}
@Module({ controllers: [InventoryController], providers: [InventoryService] })
class InventoryModule {}
@Module({
  controllers: [ManagementController, SellerController, PromotionsController],
  providers: [ManagementService, PromotionsService],
})
class ManagementModule {}
@Module({ controllers: [SupportController] })
class NotificationsModule {}
@Module({
  imports: [CatalogModule, CartModule, AuthModule],
  controllers: [AiController, CustomerToolsController],
  providers: [AiService],
})
class AiGatewayModule {}
@Module({
  imports: [
    InfrastructureModule,
    AuthModule,
    CatalogModule,
    CartModule,
    OrdersModule,
    StoreChatModule,
    FulfillmentModule,
    PaymentsModule,
    InventoryModule,
    ManagementModule,
    NotificationsModule,
    AiGatewayModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }, JobsService],
})
export class AppModule {}
