-- Сторно витрати замість видалення: документ, що впливає на фінанси точки, не
-- має зникати без сліду. Це вирівнює Expense з рештою фінансових документів
-- (Operation / UsdtOperation / CashMovement), де сторно вже м'яке.
ALTER TABLE "Expense" ADD COLUMN "cancelled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Expense" ADD COLUMN "cancelNote" TEXT;
ALTER TABLE "Expense" ADD COLUMN "cancelledAt" TIMESTAMP(3);
