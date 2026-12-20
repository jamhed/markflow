import { pino } from 'pino';

export const logger = pino({ level: process.env.MARKFLOW_LOG_LEVEL || 'warn' });
export default logger;
