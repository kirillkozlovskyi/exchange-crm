import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { FinanceService } from './finance.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { startOfDay, endOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth } from 'date-fns';

@UseGuards(JwtAuthGuard)
@Controller('finance')
export class FinanceController {
  constructor(private service: FinanceService) {}

  @Get('daily')
  daily(@Query('date') date?: string) {
    return this.service.getDailySummary(date ? new Date(date) : new Date());
  }

  @Get('weekly')
  weekly(@Query('date') date?: string) {
    return this.service.getWeeklySummary(date ? new Date(date) : new Date());
  }

  @Get('monthly')
  monthly(@Query('date') date?: string) {
    return this.service.getMonthlySummary(date ? new Date(date) : new Date());
  }

  // Деталізація періоду по днях і змінах (Фінанси → «По змінах»).
  // period: daily | weekly | monthly — ті самі межі, що й у підсумках вище.
  @Get('shifts')
  shifts(@Query('period') period?: string, @Query('date') date?: string) {
    const d = date ? new Date(date) : new Date();
    const [from, to] =
      period === 'monthly'
        ? [startOfMonth(d), endOfMonth(d)]
        : period === 'weekly'
          ? [startOfWeek(d, { weekStartsOn: 1 }), endOfWeek(d, { weekStartsOn: 1 })]
          : [startOfDay(d), endOfDay(d)];
    return this.service.getShiftsByDay(from, to);
  }

  // Серія прибутку по днях (дашборд «Огляд»); days ≤ 90.
  @Get('series')
  series(@Query('days') days?: string) {
    return this.service.getDailySeries(days ? Number(days) : 14);
  }
}
