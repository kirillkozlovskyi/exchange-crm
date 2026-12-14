import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { format } from 'date-fns';

// Без параметра date НБУ після ~15:30 віддає курс на НАСТУПНИЙ день — тому
// явно запитуємо курс на сьогодні (дата за Києвом).
const nbuUrlToday = () => {
  const d = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' }).replace(/-/g, '');
  return `https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?date=${d}&json`;
};
const round4 = (n: number) => Math.round(n * 10000) / 10000;

// Автопідтягування курсів НБУ за розкладом. Раз на годину перевіряє: якщо
// увімкнено (nbu_auto_update) і сьогодні ще не оновлювали — тягне курси НБУ й
// оновлює активні курси кожної точки як НБУ ± задані % (nbu_buy_pct/nbu_sell_pct).
// Оновлення in-place (без нових версій), щоб не роздувати історію.
@Injectable()
export class NbuAutoService implements OnModuleInit {
  private readonly logger = new Logger(NbuAutoService.name);

  constructor(
    private prisma: PrismaService,
    private settings: SettingsService,
  ) {}

  onModuleInit() {
    // Перша перевірка невдовзі після старту, далі щогодини.
    setTimeout(() => this.tick().catch(() => {}), 30_000);
    setInterval(() => this.tick().catch(() => {}), 60 * 60 * 1000);
  }

  async tick() {
    if (!(await this.settings.getNbuAutoUpdate())) return;
    const today = format(new Date(), 'yyyy-MM-dd');
    if ((await this.settings.get('nbu_last_run')) === today) return;

    const map = await this.fetchNbu();
    if (!map) return; // мережева помилка — спробуємо на наступному тіку

    const { buyPct, sellPct } = await this.settings.getNbuRates();
    const active = await this.prisma.rate.findMany({ where: { status: 'ACTIVE' } });
    let updated = 0;
    for (const rt of active) {
      const nbu = map[rt.currency];
      if (!nbu || !(nbu > 0)) continue;
      await this.prisma.rate.update({
        where: { id: rt.id },
        data: { buy: round4(nbu * (1 + buyPct / 100)), sell: round4(nbu * (1 + sellPct / 100)) },
      });
      updated += 1;
    }
    await this.settings.set('nbu_last_run', today);
    this.logger.log(`НБУ-автокурси: оновлено ${updated} курс(ів) за ${today}`);
  }

  private async fetchNbu(): Promise<Record<string, number> | null> {
    const ref = await this.getReference();
    return ref ? ref.rates : null;
  }

  /**
   * Історія офіційного курсу НБУ однієї валюти за період (дати YYYY-MM-DD),
   * новіші зверху. Не зберігаємо в себе — НБУ сам тримає всю історію.
   * Через бекенд, бо цей ендпоінт НБУ не віддає CORS-заголовків.
   * null — НБУ недоступний.
   */
  async getHistory(valcode: string, start: string, end: string): Promise<{ date: string; rate: number }[] | null> {
    const ymd = (d: string) => d.replace(/-/g, '');
    const url =
      `https://bank.gov.ua/NBU_Exchange/exchange_site?start=${ymd(start)}&end=${ymd(end)}` +
      `&valcode=${encodeURIComponent(valcode.toLowerCase())}&sort=exchangedate&order=desc&json`;
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const list = (await res.json()) as { exchangedate: string; rate_per_unit?: number; rate: number; units?: number }[];
      return list.map((r) => {
        const [dd, mm, yyyy] = r.exchangedate.split('.');
        // rate — за `units` одиниць (напр. 10 JPY); rate_per_unit — за одну.
        const rate = r.rate_per_unit ?? r.rate / (r.units || 1);
        return { date: `${yyyy}-${mm}-${dd}`, rate: Number(rate) };
      });
    } catch {
      return null;
    }
  }

  /** Довідкові курси НБУ для відображення в адмінці: { дата, {код: курс} }. */
  async getReference(): Promise<{ date: string; rates: Record<string, number> } | null> {
    try {
      const res = await fetch(nbuUrlToday());
      if (!res.ok) return null;
      const list = (await res.json()) as { cc: string; rate: number; exchangedate: string }[];
      const map: Record<string, number> = {};
      for (const r of list) map[r.cc] = Number(r.rate);
      return { date: list[0]?.exchangedate ?? '', rates: map };
    } catch {
      return null;
    }
  }
}
