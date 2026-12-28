import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CustomersService } from './customers.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@UseGuards(JwtAuthGuard)
@Controller('customers')
export class CustomersController {
  constructor(private service: CustomersService) {}

  // Касир і адмін: пошук за імʼям або телефоном.
  @Get('search')
  search(@Query('q') q: string) {
    return this.service.search(q);
  }

  // Касир і адмін: додати клієнта прямо з каси.
  @Post()
  create(@Body() dto: { name?: string; phone: string; initialOps?: number }) {
    return this.service.create(dto);
  }

  @Get()
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  findAll() {
    return this.service.findAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  // Касир і адмін: додати попередні операції (до системи), до першої видачі.
  @Patch(':id/prior-ops')
  addPriorOps(@Param('id', ParseIntPipe) id: number, @Body() dto: { count: number }) {
    return this.service.addPriorOps(id, dto.count);
  }

  @Get(':id/history')
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  history(@Param('id', ParseIntPipe) id: number) {
    return this.service.history(id);
  }

  // Касир і адмін: виправити імʼя / телефон клієнта.
  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: { name?: string; phone?: string }) {
    return this.service.update(id, dto);
  }
}
