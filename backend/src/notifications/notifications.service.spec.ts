import { NotificationsService } from './notifications.service';

/**
 * Тост зникає з екрана, і касир не мав де подивитись, що приходило. Журнал і
 * адресація «на всі відкриті каси точки» — саме про це.
 */
describe('NotificationsService', () => {
  const makePrisma = (over: any = {}) => ({
    notification: { createMany: jest.fn().mockResolvedValue({ count: 0 }), findMany: jest.fn().mockResolvedValue([]) },
    shift: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([]) },
    ...over,
  });

  it('зміна курсу йде касирам з ВІДКРИТОЮ зміною на цій точці', async () => {
    // Закриті зміни й чужі точки турбувати не можна: сповіщення про курс
    // корисне лише тому, хто зараз рахує угоди за цим курсом.
    const prisma = makePrisma({
      shift: { findMany: jest.fn().mockResolvedValue([{ openedById: 3 }, { openedById: 8 }]) },
    });
    await new NotificationsService(prisma as any).notifyOpenShiftCashiers(2, 'Курс USD: 44.80/45.00 → 44.95/45.40', 'RATE');

    expect(prisma.shift.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'OPEN', cashDesk: { exchangePointId: 2 } } }),
    );
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [
        { userId: 3, message: 'Курс USD: 44.80/45.00 → 44.95/45.40', kind: 'RATE' },
        { userId: 8, message: 'Курс USD: 44.80/45.00 → 44.95/45.40', kind: 'RATE' },
      ],
    });
  });

  it('один касир на двох касах точки отримує сповіщення ОДИН раз', async () => {
    // Інакше зміна курсу давала б дубль у журналі за кожну відкриту касу.
    const prisma = makePrisma({
      shift: { findMany: jest.fn().mockResolvedValue([{ openedById: 3 }, { openedById: 3 }]) },
    });
    await new NotificationsService(prisma as any).notifyOpenShiftCashiers(2, 'msg', 'RATE');
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [{ userId: 3, message: 'msg', kind: 'RATE' }],
    });
  });

  it('жодної відкритої зміни — запису немає (порожній createMany кидав би помилку)', async () => {
    const prisma = makePrisma();
    await new NotificationsService(prisma as any).notifyOpenShiftCashiers(2, 'msg', 'RATE');
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it('збій запису не валить основну операцію — сповіщення не критичні', async () => {
    const prisma = makePrisma({
      shift: { findMany: jest.fn().mockRejectedValue(new Error('db down')) },
    });
    await expect(
      new NotificationsService(prisma as any).notifyOpenShiftCashiers(2, 'msg', 'RATE'),
    ).resolves.toBeUndefined();
  });

  it('журнал віддає і прочитані, з обмеженням зверху', async () => {
    const prisma = makePrisma();
    const service = new NotificationsService(prisma as any);
    await service.getAll(3);
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 3 }, take: 100 }),
    );
    await service.getAll(3, 9999); // стеля, щоб журнал не тягнув усю історію
    expect(prisma.notification.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 500 }),
    );
  });
});
