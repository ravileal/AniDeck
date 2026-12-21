import { Module } from '@nestjs/common';
import { LogsClient } from './logs.client.js';
import { LogsController } from './logs.controller.js';

@Module({
  controllers: [LogsController],
  providers: [LogsClient],
})
export class LogsModule {}
