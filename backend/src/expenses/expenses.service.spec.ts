import { ExpensesService } from './expenses.service';

/**
 * Витрата впливає на чистий прибуток точки, тож скасування — сторно, а не
 * видалення: інакше «куди зникла оренда 4 500 ₴» неможливо ні пояснити, ні
 * відкотити. Ці тести стережуть саме цю властивість.
 */
describe('ExpensesService — сторно замість видалення', () => {
  const makePrisma = (row: any = { id: 1, amount: 4500, cancelled: false }) => ({
    expense: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
      delete: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
  });

  it('скасування НЕ видаляє запис — документ лишається в журналі', async () => {
    const prisma = makePrisma();
    const res = await new ExpensesService(prisma as any).cancel(1, 'помилково 100 000 замість 1 000');
    expect(prisma.expense.delete).not.toHaveBeenCalled();
    expect(res.cancelled).toBe(true);
    expect(res.cancelNote).toBe('помилково 100 000 замість 1 000');
    expect(res.cancelledAt).toBeInstanceOf(Date);
  });

  it('повторне сторно — помилка, щоб не затерти автора й час першого', async () => {
    const prisma = makePrisma({ id: 1, amount: 4500, cancelled: true });
    await expect(new ExpensesService(prisma as any).cancel(1)).rejects.toThrow(/вже скасовано/);
  });

  it('сторновані витрати не зменшують прибуток — відсічка на рівні запиту', async () => {
    const prisma = makePrisma();
    const service = new ExpensesService(prisma as any);
    const from = new Date('2026-08-30T00:00:00Z');
    const to = new Date('2026-08-30T23:59:59Z');

    await service.sumByPoint(from, to);
    expect(prisma.expense.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ cancelled: false }) }),
    );

    await service.listForSeries(from, to);
    expect(prisma.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ cancelled: false }) }),
    );
  });

  it('журнал показує і сторновані — у цьому сенс сторно', async () => {
    const prisma = makePrisma();
    await new ExpensesService(prisma as any).findAll({ pointId: 1 });
    const where = prisma.expense.findMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty('cancelled');
  });
});
