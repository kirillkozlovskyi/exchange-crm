import { Controller, Get, Post, Body, Param, Query, UseGuards, ParseIntPipe } from '@nestjs/common';
import { CashMovementsService } from './cash-movements.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/user.decorator';

@UseGuards(JwtAuthGuard)
@Controller('cash-movements')
export class CashMovementsController {
  constructor(private service: CashMovementsService) {}

  @Get()
  getAll(
    @Query('cashDeskId') cashDeskId?: string,
    @Query('direction') direction?: 'IN' | 'OUT',
    @Query('date') date?: string,
  ) {
    return this.service.getAll(cashDeskId ? Number(cashDeskId) : undefined, direction, date);
  }

  @Get('shift/:shiftId')
  getForShift(@Param('shiftId', ParseIntPipe) shiftId: number) {
    return this.service.getForShift(shiftId);
  }

  @Post()
  create(@Body() dto: any, @CurrentUser() user: any) {
    return this.service.create(dto, user.sub);
  }

  // Сторно помилкового руху готівки (лише поки зміна відкрита) — доступне і
  // касиру (виправити свою помилку одразу), і адміну. Запис лишається в журналі.
  @Post(':id/storno')
  storno(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { note?: string },
    @CurrentUser() user: any,
  ) {
    return this.service.storno(id, user.sub, dto?.note);
  }
}
