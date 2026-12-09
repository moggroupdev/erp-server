import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import { contracts, customers } from 'src/database/schema';

const TOP_CUSTOMERS_LIMIT = 10;

const ORIGIN_VALUES = ['offer', 'preview', 'inquiry_only', 'legacy'] as const;
type ContractOrigin = (typeof ORIGIN_VALUES)[number];

const pricedAmount = sql<number>`coalesce(sum(${contracts.totalAmount}), 0)`;
const unpricedCount = sql<number>`count(*) filter (where ${contracts.totalAmount} is null)`;

@Injectable()
export class SalesReportsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  public async getContractsSummary(params: { from?: string; to?: string }) {
    const dateRange = this.buildDateRange(params.from, params.to);
    const where = this.contractsWhere(dateRange);

    const [overview, byMonth, byOrigin, topCustomers] = await Promise.all([
      this.getOverview(where),
      this.getByMonth(where),
      this.getByOrigin(where),
      this.getTopCustomers(where),
    ]);

    return { overview, byMonth, byOrigin, topCustomers };
  }

  private buildDateRange(from?: string, to?: string): { from?: Date; to?: Date } {
    return {
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
    };
  }

  private contractsWhere(dateRange: { from?: Date; to?: Date }): SQL | undefined {
    const conditions: SQL[] = [];
    if (dateRange.from) conditions.push(gte(contracts.createdAt, dateRange.from));
    if (dateRange.to) conditions.push(lte(contracts.createdAt, dateRange.to));
    return conditions.length > 0 ? and(...conditions) : undefined;
  }

  private async getOverview(where: SQL | undefined) {
    const cancelled = sql`${contracts.cancelledAt} is not null`;
    const completed = sql`${contracts.completedAt} is not null and ${contracts.cancelledAt} is null`;
    const notStarted = sql`${contracts.cancelledAt} is null and ${contracts.completedAt} is null and ${contracts.startedAt} is null`;
    const inProgress = sql`${contracts.cancelledAt} is null and ${contracts.completedAt} is null and ${contracts.startedAt} is not null`;

    const [row] = await this.db
      .select({
        contractCount: count(),
        totalAmount: pricedAmount,
        pricedCount: sql<number>`count(*) filter (where ${contracts.totalAmount} is not null)`,
        unpricedCount,
        notStartedCount: sql<number>`count(*) filter (where ${notStarted})`,
        notStartedAmount: sql<number>`coalesce(sum(case when ${notStarted} then ${contracts.totalAmount} else null end), 0)`,
        inProgressCount: sql<number>`count(*) filter (where ${inProgress})`,
        inProgressAmount: sql<number>`coalesce(sum(case when ${inProgress} then ${contracts.totalAmount} else null end), 0)`,
        completedCount: sql<number>`count(*) filter (where ${completed})`,
        completedAmount: sql<number>`coalesce(sum(case when ${completed} then ${contracts.totalAmount} else null end), 0)`,
        cancelledCount: sql<number>`count(*) filter (where ${cancelled})`,
        cancelledAmount: sql<number>`coalesce(sum(case when ${cancelled} then ${contracts.totalAmount} else null end), 0)`,
        legacyCount: sql<number>`count(*) filter (where ${contracts.inquiryId} is null)`,
        erpNativeCount: sql<number>`count(*) filter (where ${contracts.inquiryId} is not null)`,
      })
      .from(contracts)
      .where(where);

    const notStartedCount = Number(row?.notStartedCount ?? 0);
    const inProgressCount = Number(row?.inProgressCount ?? 0);

    return {
      contractCount: Number(row?.contractCount ?? 0),
      totalAmount: Number(row?.totalAmount ?? 0),
      pricedCount: Number(row?.pricedCount ?? 0),
      unpricedCount: Number(row?.unpricedCount ?? 0),
      openCount: notStartedCount + inProgressCount,
      notStartedCount,
      notStartedAmount: Number(row?.notStartedAmount ?? 0),
      inProgressCount,
      inProgressAmount: Number(row?.inProgressAmount ?? 0),
      completedCount: Number(row?.completedCount ?? 0),
      completedAmount: Number(row?.completedAmount ?? 0),
      cancelledCount: Number(row?.cancelledCount ?? 0),
      cancelledAmount: Number(row?.cancelledAmount ?? 0),
      legacyCount: Number(row?.legacyCount ?? 0),
      erpNativeCount: Number(row?.erpNativeCount ?? 0),
    };
  }

  private async getByMonth(where: SQL | undefined) {
    const monthExpr = sql<string>`to_char(${contracts.createdAt}, 'YYYY-MM')`;

    const rows = await this.db
      .select({
        month: monthExpr,
        contractCount: count(),
        totalAmount: pricedAmount,
      })
      .from(contracts)
      .where(where)
      .groupBy(monthExpr)
      .orderBy(asc(monthExpr));

    return rows.map((row) => ({
      month: row.month,
      contractCount: Number(row.contractCount),
      totalAmount: Number(row.totalAmount),
    }));
  }

  private async getByOrigin(where: SQL | undefined) {
    const originExpr = sql<ContractOrigin>`
      case
        when ${contracts.offerId} is not null then 'offer'
        when ${contracts.previewId} is not null then 'preview'
        when ${contracts.inquiryId} is not null then 'inquiry_only'
        else 'legacy'
      end
    `;

    const rows = await this.db
      .select({
        origin: originExpr,
        contractCount: count(),
        totalAmount: pricedAmount,
        unpricedCount,
      })
      .from(contracts)
      .where(where)
      .groupBy(originExpr);

    const byKey = new Map(
      rows.map((row) => [
        row.origin,
        {
          origin: row.origin,
          contractCount: Number(row.contractCount),
          totalAmount: Number(row.totalAmount),
          unpricedCount: Number(row.unpricedCount),
        },
      ]),
    );

    return ORIGIN_VALUES.map(
      (origin) =>
        byKey.get(origin) ?? {
          origin,
          contractCount: 0,
          totalAmount: 0,
          unpricedCount: 0,
        },
    );
  }

  private async getTopCustomers(where: SQL | undefined) {
    const rows = await this.db
      .select({
        customerId: customers.id,
        customerName: customers.name,
        contractCount: count(),
        totalAmount: pricedAmount,
        unpricedCount,
      })
      .from(contracts)
      .innerJoin(customers, eq(contracts.customerId, customers.id))
      .where(where)
      .groupBy(customers.id, customers.name)
      .orderBy(desc(pricedAmount), desc(count()), asc(customers.name))
      .limit(TOP_CUSTOMERS_LIMIT);

    return rows.map((row) => ({
      customerId: row.customerId,
      customerName: row.customerName,
      contractCount: Number(row.contractCount),
      totalAmount: Number(row.totalAmount),
      unpricedCount: Number(row.unpricedCount),
    }));
  }
}
