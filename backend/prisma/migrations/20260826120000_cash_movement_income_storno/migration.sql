-- Дохід у підкріпленні (плата за перевірку валюти тощо) — дзеркало витрати:
-- готівка приходить без зустрічної видачі, тож іде прямо в прибуток зміни.
ALTER TABLE "CashMovement" ADD COLUMN "incomeCategory" TEXT;
-- Звʼязок із документом витрати, щоб сторно прибрало і його.
ALTER TABLE "CashMovement" ADD COLUMN "expenseId" INTEGER;

-- Сторно помилкового руху готівки: запис лишається в журналі, але не
-- враховується ні в касі, ні в прибутку.
ALTER TABLE "CashMovement" ADD COLUMN "cancelled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CashMovement" ADD COLUMN "cancelNote" TEXT;
ALTER TABLE "CashMovement" ADD COLUMN "cancelledAt" TIMESTAMP(3);
ALTER TABLE "CashMovement" ADD COLUMN "cancelledById" INTEGER;

ALTER TABLE "CashMovement" ADD CONSTRAINT "CashMovement_cancelledById_fkey"
  FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
