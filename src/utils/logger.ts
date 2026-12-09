export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  module: string;
  message: string;
  context?: Record<string, unknown>;
}

export type LogSink = (entry: LogEntry) => void;

export class StructuredLogger {
  private readonly moduleName: string;
  private readonly sink: LogSink;

  constructor(moduleName: string, sink?: LogSink) {
    this.moduleName = moduleName;
    this.sink = sink ?? StructuredLogger.defaultConsoleSink;
  }

  private static defaultConsoleSink(entry: LogEntry): void {
    const payload = entry.context ? ` ${JSON.stringify(entry.context)}` : '';
    const line = `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.module}] ${entry.message}${payload}`;
    if (entry.level === 'error') {
      console.error(line);
    } else if (entry.level === 'warn') {
      console.warn(line);
    } else if (entry.level === 'info') {
      console.info(line);
    } else {
      console.debug(line);
    }
  }

  private emit(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    this.sink({
      timestamp: new Date().toISOString(),
      level,
      module: this.moduleName,
      message,
      context,
    });
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.emit('debug', message, context);
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.emit('info', message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.emit('warn', message, context);
  }

  error(message: string, context?: Record<string, unknown>): void {
    this.emit('error', message, context);
  }
}
