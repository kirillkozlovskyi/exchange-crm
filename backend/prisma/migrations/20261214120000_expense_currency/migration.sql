-- Витрата у валюті: amount лишається ₴-еквівалентом (на ньому стоять Фінанси),
-- поруч — оригінал: валюта й сума, які фізично пішли з каси / заплачено.
-- Історичні записи — гривневі (currency = 'UAH', currencyAmount = NULL).
ALTER TABLE "Expense" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'UAH';
ALTER TABLE "Expense" ADD COLUMN "currencyAmount" DECIMAL(15,2);
