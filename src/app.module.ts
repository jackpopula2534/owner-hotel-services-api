import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { StorageModule } from './common/storage/storage.module';
import { LanguageMiddleware } from './common/middleware/language.middleware';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { SubscriptionGuard } from './subscription/subscription.guard';
import { SystemGuard } from './common/guards/system.guard';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { validate } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { GuestsModule } from './modules/guests/guests.module';
import { BookingsModule } from './modules/bookings/bookings.module';
import { RoomsModule } from './modules/rooms/rooms.module';
import { HotelMap3dModule } from './modules/hotel-map3d/hotel-map3d.module';
import { CampModule } from './modules/camp/camp.module';
import { RentalModule } from './modules/rental/rental.module';
import { PropertiesModule } from './modules/properties/properties.module';
import { RestaurantModule } from './modules/restaurant/restaurant.module';
import { HrModule } from './modules/hr/hr.module';
import { HrRecruitmentModule } from './modules/hr-recruitment/hr-recruitment.module';
import { UsersModule } from './modules/users/users.module';
import { ChannelsModule } from './modules/channels/channels.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { TenantsModule } from './tenants/tenants.module';
import { PlansModule } from './plans/plans.module';
import { FeaturesModule } from './features/features.module';
import { PlanFeaturesModule } from './plan-features/plan-features.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { SubscriptionFeaturesModule } from './subscription-features/subscription-features.module';
import { DunningModule } from './dunning/dunning.module';
import { CouponsModule } from './coupons/coupons.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { UsageMeteringModule } from './usage-metering/usage-metering.module';
import { AdminAnalyticsModule } from './admin-analytics/admin-analytics.module';
import { OperatingCostsModule } from './modules/operating-costs/operating-costs.module';
import { AiGatewayModule } from './modules/ai-gateway/ai-gateway.module';
import { AddonQuotaModule } from './modules/addon-quotas/addon-quota.module';
import { AddonPurchaseModule } from './modules/addon-purchases/addon-purchase.module';
import { ImpersonationModule } from './impersonation/impersonation.module';
import { DataExportModule } from './data-export/data-export.module';
import { StatusPageModule } from './status-page/status-page.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { BrandingModule } from './branding/branding.module';
import { QueueMonitorModule } from './queue-monitor/queue-monitor.module';
import { InvoicesModule } from './invoices/invoices.module';
import { InvoiceItemsModule } from './invoice-items/invoice-items.module';
import { PaymentsModule } from './payments/payments.module';
import { AdminsModule } from './admins/admins.module';
import { FeatureAccessModule } from './feature-access/feature-access.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { SubscriptionModule } from './subscription/subscription.module';
import { AdminApprovalModule } from './admin-approval/admin-approval.module';
import { SubscriptionManagementModule } from './subscription-management/subscription-management.module';
import { AdminPanelModule } from './admin-panel/admin-panel.module';
import { AdminModule } from './admin/admin.module';
import { SeederModule } from './seeder/seeder.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ContactModule } from './contact/contact.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { LoyaltyModule } from './loyalty/loyalty.module';
import { CrmModule } from './modules/crm/crm.module';
import { WebsiteModule } from './modules/website/website.module';
import { PromotionsModule } from './promotions/promotions.module';
import { EmailModule } from './email/email.module';
import { PromptPayModule } from './promptpay/promptpay.module';
import { TwoFactorAuthModule } from './two-factor-auth/two-factor-auth.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { CacheModule } from './cache/cache.module';
import { ReportsModule } from './modules/reports/reports.module';
import { LineNotifyModule } from './line-notify/line-notify.module';
import { MessagingModule } from './modules/messaging/messaging.module';
import { I18nModule } from './i18n/i18n.module';
import { DatabaseOptimizationModule } from './database-optimization/database-optimization.module';
import { MobileApiModule } from './mobile-api/mobile-api.module';
import { PushNotificationsModule } from './push-notifications/push-notifications.module';
import { HealthModule } from './health/health.module';
import { HousekeepingModule } from './modules/housekeeping/housekeeping.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { SearchModule } from './modules/search/search.module';
import { StaffModule } from './modules/staff/staff.module';
import { MaintenanceModule } from './modules/maintenance/maintenance.module';
import { AddonModule } from './modules/addons/addon.module';
import { AddonTrialRequestModule } from './modules/addon-trial-requests/addon-trial-request.module';
import { BankAccountsModule } from './modules/bank-accounts/bank-accounts.module';
import { PaymentSettingsModule } from './modules/payment-settings/payment-settings.module';
import { PaymentAccountsModule } from './modules/payment-accounts/payment-accounts.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { ProcurementUsersModule } from './modules/procurement-users/procurement-users.module';
import { WarehouseUsersModule } from './modules/warehouse-users/warehouse-users.module';
import { AccountingUsersModule } from './modules/accounting-users/accounting-users.module';
import { HotelTerminalUsersModule } from './modules/hotel-terminal-users/hotel-terminal-users.module';
import { HrTerminalUsersModule } from './modules/hr-terminal-users/hr-terminal-users.module';
import { TenantUsersModule } from './modules/tenant-users/tenant-users.module';
import { SubSystemsModule } from './modules/sub-systems/sub-systems.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { CostAccountingModule } from './modules/cost-accounting/cost-accounting.module';
import { DocumentSettingsModule } from './modules/document-settings/document-settings.module';
// ─── Accounting System ────────────────────────────────────────────────────────
import { AccountingModule } from './modules/accounting/accounting.module';
import { AccountsReceivableModule } from './modules/accounts-receivable/accounts-receivable.module';
import { AccountsPayableModule } from './modules/accounts-payable/accounts-payable.module';
import { TaxManagementModule } from './modules/tax-management/tax-management.module';
import { NightAuditModule } from './modules/night-audit/night-audit.module';
import { CashManagementModule } from './modules/cash-management/cash-management.module';
import { FixedAssetsModule } from './modules/fixed-assets/fixed-assets.module';
import { StripePaymentsModule } from './stripe/stripe.module';
import { TrueMoneyModule } from './truemoney/truemoney.module';
import { ScheduleModule } from '@nestjs/schedule';
import { DataRetentionModule } from './common/data-retention.module';
import { TenantModule } from './common/tenant/tenant.module';
import { TenantContextMiddleware } from './common/tenant/tenant-context.middleware';
import { TenantGuard } from './common/guards/tenant.guard';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate, // throws at startup if any required env var is missing
    }),
    // Registered here, not taken from AuthModule's re-export, so the global
    // SystemGuard can decode a bearer token without AppModule depending on a
    // feature module for it. Verify-only: this instance never signs anything.
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('JWT_SECRET'),
      }),
    }),
    StorageModule,
    EventEmitterModule.forRoot({
      // Use this so event handlers don't block the emitter
      wildcard: false,
      delimiter: '.',
      maxListeners: 20,
      verboseMemoryLeak: true,
    }),
    TenantModule, // ← global tenant context — must load before PrismaModule
    PrismaModule,
    AuthModule,
    GuestsModule,
    BookingsModule,
    RoomsModule,
    HotelMap3dModule,
    CampModule,
    RentalModule,
    PropertiesModule,
    RestaurantModule,
    HrModule,
    HrRecruitmentModule,
    UsersModule,
    ChannelsModule,
    ReviewsModule,
    DatabaseModule,
    TenantsModule,
    PlansModule,
    FeaturesModule,
    PlanFeaturesModule,
    SubscriptionsModule,
    SubscriptionFeaturesModule,
    DunningModule,
    CouponsModule,
    WebhooksModule,
    UsageMeteringModule,
    AdminAnalyticsModule,
    OperatingCostsModule,
    AiGatewayModule,
    AddonQuotaModule,
    AddonPurchaseModule,
    ImpersonationModule,
    DataExportModule,
    StatusPageModule,
    AnnouncementsModule,
    ApiKeysModule,
    BrandingModule,
    QueueMonitorModule,
    InvoicesModule,
    InvoiceItemsModule,
    PaymentsModule,
    AdminsModule,
    FeatureAccessModule,
    OnboardingModule,
    SubscriptionModule,
    AdminApprovalModule,
    SubscriptionManagementModule,
    AdminPanelModule,
    AdminModule,
    SeederModule,
    NotificationsModule,
    ContactModule,
    AnalyticsModule,
    LoyaltyModule,
    CrmModule,
    WebsiteModule,
    PromotionsModule,
    EmailModule,
    PromptPayModule,
    TwoFactorAuthModule,
    AuditLogModule,
    CacheModule,
    ReportsModule,
    LineNotifyModule,
    MessagingModule,
    I18nModule,
    DatabaseOptimizationModule,
    MobileApiModule,
    PushNotificationsModule,
    HealthModule,
    HousekeepingModule,
    DashboardModule,
    SearchModule,
    StaffModule,
    MaintenanceModule,
    AddonModule,
    AddonTrialRequestModule,
    BankAccountsModule,
    PaymentSettingsModule,
    PaymentAccountsModule,
    InventoryModule,
    ProcurementUsersModule,
    WarehouseUsersModule,
    AccountingUsersModule,
    HotelTerminalUsersModule,
    HrTerminalUsersModule,
    TenantUsersModule,
    SubSystemsModule,
    IntegrationsModule,
    CostAccountingModule,
    DocumentSettingsModule,
    // ─── Accounting System ──────────────────────────────────────────────────
    AccountingModule,
    AccountsReceivableModule,
    AccountsPayableModule,
    TaxManagementModule,
    NightAuditModule,
    CashManagementModule,
    FixedAssetsModule,
    StripePaymentsModule,
    TrueMoneyModule,
    ThrottlerModule.forRoot([
      {
        ttl: 60, // 60 seconds window
        limit: 100, // 100 requests per IP per window (global default)
      },
    ]),
    ScheduleModule.forRoot(), // PDPA cron jobs (DataRetentionModule)
    DataRetentionModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      // W2.1 — TenantGuard registered GLOBALLY so cross-tenant URL-param
      // attempts are blocked on every controller automatically. Defence in
      // depth on top of the Prisma `$use` tenant-scope middleware
      // (which patches `where` clauses on every query).
      //
      // It reads the bearer token itself rather than request.user, because a
      // global guard runs before the controller's JwtAuthGuard — reading
      // request.user made it a silent no-op. Skips @Public routes; the
      // isPlatformAdmin claim is the only bypass. See TenantGuard.
      provide: APP_GUARD,
      useClass: TenantGuard,
    },
    {
      provide: APP_GUARD,
      useClass: SubscriptionGuard,
    },
    {
      // SystemGuard keeps a token minted by a sub-system inside that sub-system.
      // Registered globally so the default is DENY: a POS token reaches only the
      // endpoints that carry @AllowSystems('pos'). It reads the bearer token
      // itself rather than request.user, because a global guard runs before the
      // controller's JwtAuthGuard — same constraint TenantGuard documents.
      provide: APP_GUARD,
      useClass: SystemGuard,
    },
    {
      // Register the global exception filter as a DI-managed provider so it
      // can inject I18nService and localise error messages per request.
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
  ],
})
export class AppModule implements NestModule {
  /**
   * Wire the LanguageMiddleware to every route so each request has `req.language`
   * resolved before guards/filters run.
   */
  configure(consumer: MiddlewareConsumer): void {
    // Order matters: TenantContextMiddleware must run before the JWT guard
    // so that the AsyncLocalStorage frame exists when the guard decodes the
    // token. Express runs middleware in registration order — register the
    // tenant context first.
    consumer.apply(TenantContextMiddleware, LanguageMiddleware).forRoutes('*');
  }
}
