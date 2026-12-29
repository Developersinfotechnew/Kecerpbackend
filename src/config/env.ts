import 'dotenv/config';

/**
 * Environment, validated once at boot.
 *
 * The process refuses to start on a missing or malformed value. A server that
 * boots with a bad config and fails later, mid-request, is worse than one that
 * refuses to boot at all.
 */

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value.trim();
}

function integer(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new Error(`Environment variable ${name} must be an integer, got: ${raw}`);
  }
  return parsed;
}

const nodeEnv = optional('NODE_ENV', 'development');
const isProduction = nodeEnv === 'production';

/** Access token secret must differ from the refresh secret. */
const accessSecret = required('JWT_ACCESS_SECRET');
const refreshSecret = required('JWT_REFRESH_SECRET');

if (isProduction) {
  if (accessSecret.length < 32) {
    throw new Error('JWT_ACCESS_SECRET must be at least 32 characters in production');
  }
  if (refreshSecret.length < 32) {
    throw new Error('JWT_REFRESH_SECRET must be at least 32 characters in production');
  }
}

if (accessSecret === refreshSecret) {
  throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different values');
}

export const env = {
  nodeEnv,
  isProduction,
  isTest: nodeEnv === 'test',

  port: integer('PORT', 4000),

  mongoUri: required('MONGO_URI'),
  redisUrl: optional('REDIS_URL', 'redis://localhost:6379'),

  jwt: {
    accessSecret,
    accessTtl: optional('JWT_ACCESS_TTL', '15m'),
    refreshSecret,
    refreshTtlDays: integer('JWT_REFRESH_TTL_DAYS', 30),
  },

  corsOrigin: optional('CORS_ORIGIN', 'http://localhost:3000'),

  /** Where uploaded files land on disk. Not served directly. */
  uploadDir: optional('UPLOAD_DIR', 'uploads'),

  /** Maximum accepted upload, in bytes. */
  uploadMaxBytes: integer('UPLOAD_MAX_BYTES', 100 * 1024 * 1024),

  /** How long a signed download link stays valid. */
  uploadTokenTtl: optional('UPLOAD_TOKEN_TTL', '7d'),

  /**
   * S3 object storage for uploads.
   *
   * Empty S3_BUCKET = disk mode (local dev, UPLOAD_DIR). When a bucket is
   * set, uploads are PUT to S3 and downloads are presigned GETs — required
   * on App Runner, whose container root filesystem is read-only at runtime,
   * and durable across rebuilds/scale events (unlike any local dir).
   *
   * Credentials: App Runner / ECS expose the service IAM role through
   * AWS_CONTAINER_CREDENTIALS_FULL_URI, read by the S3 client at runtime —
   * no static keys. For local dev set S3_ACCESS_KEY_ID /
   * S3_SECRET_ACCESS_KEY instead.
   */
  s3: {
    bucket: optional('S3_BUCKET', ''),
    region: optional('S3_REGION', 'ap-south-1'),
    keyPrefix: optional('S3_KEY_PREFIX', 'kec-erp/uploads'),
    accessKeyId: optional('S3_ACCESS_KEY_ID', ''),
    secretAccessKey: optional('S3_SECRET_ACCESS_KEY', ''),
  },

  bcryptRounds: integer('BCRYPT_ROUNDS', 12),

  seedDemoUsers: optional('SEED_DEMO_USERS', '0') === '1',
} as const;

export type Env = typeof env;
