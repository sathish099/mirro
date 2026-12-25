import IORedis, { type RedisOptions } from 'ioredis';

export function createRedisClient(url = process.env.REDIS_URL || 'redis://localhost:6379'): IORedis {
  const isTls = url.startsWith('rediss://');
  const options: RedisOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    ...(isTls ? { tls: {} } : {}),
  };
  return new IORedis(url, options);
}