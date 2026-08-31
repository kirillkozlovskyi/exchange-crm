import { Controller, Get, Patch, Param, Query, UseGuards, ParseIntPipe } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/user.decorator';

@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private service: NotificationsService) {}

  @Get()
  getUnread(@CurrentUser() user: any) {
    return this.service.getUnread(user.sub);
  }

  // Повний журнал (прочитані теж) — «Сповіщення» в касі та адмінці.
  @Get('all')
  getAll(@CurrentUser() user: any, @Query('limit') limit?: string) {
    return this.service.getAll(user.sub, limit ? Number(limit) : undefined);
  }

  @Patch(':id/read')
  markRead(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.service.markRead(id, user.sub);
  }

  @Patch('read-all')
  markAllRead(@CurrentUser() user: any) {
    return this.service.markAllRead(user.sub);
  }
}
