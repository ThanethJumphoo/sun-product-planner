import {
  BadRequestException,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import * as fs from 'fs';
import * as oracledb from 'oracledb';
import prisma from '../../lib/prisma';
import { decryptSecret, encryptSecret } from '../../lib/secretBox';

export interface OracleConnectionConfig {
  host: string;
  port: string;
  service: string;
  user: string;
  password: string;
}
type OracleField = keyof OracleConnectionConfig;
type ConfigSource = 'settings' | 'env';

const ORACLE_FIELDS: OracleField[] = [
  'host',
  'port',
  'service',
  'user',
  'password',
];

/** system_settings keys of the Oracle connection (the password is stored encrypted). */
export const ORACLE_SETTING_KEYS: Record<OracleField, string> = {
  host: 'oracle_db_host',
  port: 'oracle_db_port',
  service: 'oracle_db_service',
  user: 'oracle_db_user',
  password: 'oracle_db_pass',
};

const ORACLE_ENV_KEYS: Record<OracleField, string> = {
  host: 'ORACLE_DB_HOST',
  port: 'ORACLE_DB_PORT',
  service: 'ORACLE_DB_SERVICE',
  user: 'ORACLE_DB_USER',
  password: 'ORACLE_DB_PASS',
};

const connectStringOf = (c: OracleConnectionConfig) =>
  `${c.host}:${c.port}/${c.service}`;

const missingFields = (c: OracleConnectionConfig) =>
  ORACLE_FIELDS.filter((k) => !c[k]);

const errorMessage = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

@Injectable()
export class OracleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OracleService.name);
  private pool: oracledb.Pool;

  constructor() {
    try {
      const defaultDir = 'C:\\oracle\\instantclient_19_24';
      const libDir =
        process.env.ORACLE_CLIENT_LIB_DIR ||
        (process.platform === 'win32' && fs.existsSync(defaultDir)
          ? defaultDir
          : undefined);

      if (libDir) {
        oracledb.initOracleClient({ libDir });
        this.logger.log(
          `✅ Oracle Client initialized in Thick mode with libDir: ${libDir}`,
        );
      } else {
        oracledb.initOracleClient();
        this.logger.log('✅ Oracle Client initialized in Thick mode');
      }
    } catch (err: any) {
      if (err.message && !err.message.includes('already been initialized')) {
        this.logger.error('Failed to initialize Oracle Client:', err.message);
      }
    }
  }

  async onModuleInit() {
    try {
      const config = await this.resolveConfig();
      const missing = missingFields(config);
      if (missing.length > 0) {
        throw new Error(
          `Oracle DB connection is not fully configured (missing: ${missing.join(', ')}). ` +
            'Set it in Settings > ERP Integration or in the ORACLE_DB_* environment variables.',
        );
      }
      this.pool = await this.createPool(config);
      this.logger.log(
        `Oracle DB Connection Pool created successfully (${config.user}@${connectStringOf(config)}).`,
      );
    } catch (error) {
      this.logger.error(
        'Failed to create Oracle DB Connection Pool. Check the Oracle connection settings.',
        error,
      );
    }
  }

  private createPool(config: OracleConnectionConfig) {
    return oracledb.createPool({
      user: config.user,
      password: config.password,
      connectString: connectStringOf(config),
      poolMin: 2,
      poolMax: 10,
      poolIncrement: 2,
    });
  }

  /** Connection values from Settings (system_settings); each one falls back to its ORACLE_DB_* env value. */
  async resolveConfig(): Promise<
    OracleConnectionConfig & { sources: Record<OracleField, ConfigSource> }
  > {
    const rows = await prisma.systemSetting.findMany({
      where: { key: { in: Object.values(ORACLE_SETTING_KEYS) } },
    });
    const stored = new Map(rows.map((r) => [r.key, r.value]));
    const config = {} as OracleConnectionConfig;
    const sources = {} as Record<OracleField, ConfigSource>;
    for (const field of ORACLE_FIELDS) {
      const raw = stored.get(ORACLE_SETTING_KEYS[field]);
      const fromSettings =
        field === 'password' ? decryptSecret(raw) : raw?.trim() || null;
      if (field === 'password' && raw && fromSettings === null) {
        this.logger.warn(
          'Stored Oracle password could not be decrypted (encryption key changed?). Using ORACLE_DB_PASS.',
        );
      }
      config[field] = fromSettings || process.env[ORACLE_ENV_KEYS[field]] || '';
      sources[field] = fromSettings ? 'settings' : 'env';
    }
    return { ...config, sources };
  }

  /** Current connection settings for the Settings screen. The password is never returned. */
  async getConnectionInfo() {
    const { password, sources, ...rest } = await this.resolveConfig();
    return {
      ...rest,
      hasPassword: Boolean(password),
      sources,
      connected: Boolean(this.pool),
    };
  }

  /**
   * Opens a one-off connection with the given values (empty password = current one)
   * and checks the objects Auto Create Batch needs. Nothing is saved.
   */
  async testConnection(input: Partial<OracleConnectionConfig>) {
    const config = await this.mergeInput(input);
    const missing = missingFields(config);
    if (missing.length > 0) {
      return {
        success: false,
        message: `กรุณากรอก ${missing.join(', ')}`,
        checks: [],
      };
    }
    let connection: oracledb.Connection | undefined;
    try {
      connection = await oracledb.getConnection({
        user: config.user,
        password: config.password,
        connectString: connectStringOf(config),
      });
      const conn = connection;
      const opts = { outFormat: oracledb.OUT_FORMAT_OBJECT };
      const who = await conn.execute<{ DB_USER: string; DB_NAME: string }>(
        `SELECT USER AS DB_USER, SYS_CONTEXT('USERENV', 'DB_NAME') AS DB_NAME FROM DUAL`,
        {},
        opts,
      );
      const checks: Array<{ name: string; ok: boolean; message?: string }> = [];
      for (const table of [
        'SG_GME_BATCH_INF',
        'GME_BATCH_HEADER',
        'GMD_RECIPES',
      ]) {
        try {
          await conn.execute(`SELECT 1 FROM ${table} WHERE ROWNUM = 0`);
          checks.push({ name: table, ok: true });
        } catch (err) {
          checks.push({ name: table, ok: false, message: errorMessage(err) });
        }
      }
      try {
        const pkg = await conn.execute<{ CNT: number }>(
          `SELECT COUNT(*) AS CNT FROM ALL_OBJECTS
           WHERE OBJECT_NAME = 'GME_API_PUB' AND OBJECT_TYPE = 'PACKAGE' AND STATUS = 'VALID'`,
          {},
          opts,
        );
        const ok = Number(pkg.rows?.[0]?.CNT) > 0;
        checks.push({
          name: 'GME_API_PUB',
          ok,
          message: ok
            ? undefined
            : 'Package GME_API_PUB is not visible to this user',
        });
      } catch (err) {
        checks.push({
          name: 'GME_API_PUB',
          ok: false,
          message: errorMessage(err),
        });
      }
      return {
        success: true,
        dbUser: who.rows?.[0]?.DB_USER,
        dbName: who.rows?.[0]?.DB_NAME,
        checks,
      };
    } catch (err) {
      return { success: false, message: errorMessage(err), checks: [] };
    } finally {
      if (connection) {
        try {
          await connection.close();
        } catch {
          /* ignore */
        }
      }
    }
  }

  /**
   * Saves new connection settings. A new pool is built and tested first; only when it
   * connects are the settings stored and the old pool replaced (no restart needed).
   * Empty password = keep the current one.
   */
  async updateConnection(
    input: Partial<OracleConnectionConfig>,
    userId?: number,
  ) {
    const config = await this.mergeInput(input);
    const missing = missingFields(config);
    if (missing.length > 0) {
      throw new BadRequestException(`กรุณากรอก ${missing.join(', ')}`);
    }
    if (!/^\d+$/.test(config.port)) {
      throw new BadRequestException('Port ต้องเป็นตัวเลข');
    }

    let newPool: oracledb.Pool | undefined;
    try {
      newPool = await this.createPool(config);
      const conn = await newPool.getConnection();
      try {
        await conn.execute('SELECT 1 FROM DUAL');
      } finally {
        await conn.close();
      }
    } catch (err) {
      if (newPool) await newPool.close(0).catch(() => undefined);
      throw new BadRequestException(
        `เชื่อมต่อ Oracle ไม่สำเร็จ จึงยังไม่ได้บันทึก: ${errorMessage(err)}`,
      );
    }

    const values: Record<OracleField, string> = {
      ...config,
      password: encryptSecret(config.password),
    };
    try {
      await prisma.$transaction(
        ORACLE_FIELDS.map((field) =>
          prisma.systemSetting.upsert({
            where: { key: ORACLE_SETTING_KEYS[field] },
            update: {
              value: values[field],
              category: 'ORACLE_DB',
              updatedBy: userId ?? null,
            },
            create: {
              key: ORACLE_SETTING_KEYS[field],
              value: values[field],
              category: 'ORACLE_DB',
              description: `Oracle DB connection: ${field}`,
              updatedBy: userId ?? null,
            },
          }),
        ),
      );
    } catch (err) {
      await newPool.close(0).catch(() => undefined);
      throw err;
    }

    const oldPool = this.pool;
    this.pool = newPool;
    if (oldPool) {
      oldPool
        .close(30)
        .catch((err) =>
          this.logger.error('Error closing previous Oracle pool', err),
        );
    }
    this.logger.log(
      `Oracle DB connection switched to ${config.user}@${connectStringOf(config)}`,
    );
    return this.getConnectionInfo();
  }

  private async mergeInput(
    input: Partial<OracleConnectionConfig> | undefined,
  ): Promise<OracleConnectionConfig> {
    const current = await this.resolveConfig();
    const text = (k: OracleField) => {
      const v: unknown = input?.[k];
      return typeof v === 'string' || typeof v === 'number'
        ? String(v).trim()
        : '';
    };
    return {
      host: text('host') || current.host,
      port: text('port') || current.port,
      service: text('service') || current.service,
      user: text('user') || current.user,
      // passwords may contain spaces, so they are not trimmed
      password:
        typeof input?.password === 'string' && input.password !== ''
          ? input.password
          : current.password,
    };
  }

  async onModuleDestroy() {
    if (this.pool) {
      try {
        await this.pool.close(10);
        this.logger.log('Oracle DB Connection Pool closed.');
      } catch (error) {
        this.logger.error('Error closing Oracle DB Connection Pool', error);
      }
    }
  }

  /**
   * Fast Data Loading: Fetch all rows for a query.
   * Best for queries that return moderately large datasets that fit in memory.
   */
  async executeQuery<T = any>(
    sql: string,
    binds: any = {},
    options: oracledb.ExecuteOptions = {},
  ): Promise<T[]> {
    if (!this.pool) {
      throw new Error('Oracle DB Connection Pool is not initialized.');
    }
    let connection: oracledb.Connection;
    try {
      connection = await this.pool.getConnection();

      const execOptions: oracledb.ExecuteOptions = {
        outFormat: oracledb.OUT_FORMAT_OBJECT,
        // Override global fetchArraySize if needed
        fetchArraySize: 10000,
        ...options,
      };

      const result = await connection.execute<T>(sql, binds, execOptions);
      return result.rows || [];
    } catch (error) {
      this.logger.error(`Error executing query: ${sql}`, error);
      throw error;
    } finally {
      if (connection) {
        try {
          await connection.close();
        } catch (err) {
          this.logger.error('Error closing connection', err);
        }
      }
    }
  }

  /**
   * Run several statements on one connection (e.g. INSERT + COMMIT + PL/SQL).
   * The callback commits explicitly; anything not committed is rolled back.
   */
  async withConnection<T>(
    fn: (connection: oracledb.Connection) => Promise<T>,
  ): Promise<T> {
    if (!this.pool) {
      throw new Error('Oracle DB Connection Pool is not initialized.');
    }
    const connection = await this.pool.getConnection();
    try {
      return await fn(connection);
    } catch (error) {
      try {
        await connection.rollback();
      } catch (rollbackErr) {
        this.logger.error('Error rolling back Oracle transaction', rollbackErr);
      }
      throw error;
    } finally {
      try {
        await connection.close();
      } catch (err) {
        this.logger.error('Error closing connection', err);
      }
    }
  }

  /**
   * Fast Data Loading: Stream massive datasets.
   * Best for huge tables (e.g. millions of rows)
   * to avoid Out of Memory errors.
   */
  async getStream(
    sql: string,
    binds: any = {},
    options: oracledb.ExecuteOptions = {},
  ) {
    if (!this.pool) {
      throw new Error('Oracle DB Connection Pool is not initialized.');
    }
    const connection = await this.pool.getConnection();

    try {
      const execOptions: oracledb.ExecuteOptions = {
        outFormat: oracledb.OUT_FORMAT_OBJECT,
        resultSet: true, // Enable Result Set for streaming
        prefetchRows: 10000, // Pre-fetch rows for stream efficiency
        fetchArraySize: 10000,
        ...options,
      };

      const result = await connection.execute(sql, binds, execOptions);
      const stream = result.resultSet.toQueryStream();

      // Ensure connection is closed when stream is fully read or errors out
      stream.on('close', async () => {
        try {
          await connection.close();
        } catch (err) {
          this.logger.error('Error closing connection from stream', err);
        }
      });

      stream.on('error', async (err) => {
        this.logger.error('Stream error', err);
        try {
          await connection.close();
        } catch (closeErr) {
          this.logger.error(
            'Error closing connection from stream error handler',
            closeErr,
          );
        }
      });

      return stream;
    } catch (error) {
      try {
        await connection.close();
      } catch (closeErr) {
        this.logger.error(
          'Error closing connection after stream execute failure',
          closeErr,
        );
      }
      throw error;
    }
  }
}
