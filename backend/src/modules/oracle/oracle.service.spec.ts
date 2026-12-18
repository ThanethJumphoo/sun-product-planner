import prisma from '../../lib/prisma';
import { decryptSecret, encryptSecret } from '../../lib/secretBox';
import { ORACLE_SETTING_KEYS, OracleService } from './oracle.service';

jest.mock('oracledb', () => ({
  initOracleClient: jest.fn(),
  OUT_FORMAT_OBJECT: 4002,
}));

describe('Oracle connection settings', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env.JWT_SECRET = 'test-secret';
    process.env.ORACLE_DB_HOST = '10.0.0.1';
    process.env.ORACLE_DB_PORT = '1522';
    process.env.ORACLE_DB_SERVICE = 'PROD';
    process.env.ORACLE_DB_USER = 'apps';
    process.env.ORACLE_DB_PASS = 'env-pass';
  });

  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('encrypts secrets so they are not stored in plain text', () => {
    const enc = encryptSecret('s3cret pass');
    expect(enc).not.toContain('s3cret');
    expect(decryptSecret(enc)).toBe('s3cret pass');
    process.env.JWT_SECRET = 'other-key';
    expect(decryptSecret(enc)).toBeNull();
  });

  it('uses the .env values when nothing is saved in Settings', async () => {
    jest.spyOn(prisma.systemSetting, 'findMany').mockResolvedValue([]);
    const config = await new OracleService().resolveConfig();
    expect(config).toMatchObject({
      host: '10.0.0.1',
      port: '1522',
      service: 'PROD',
      user: 'apps',
      password: 'env-pass',
    });
    expect(config.sources.host).toBe('env');
  });

  it('prefers saved Settings and never returns the password to the screen', async () => {
    jest.spyOn(prisma.systemSetting, 'findMany').mockResolvedValue([
      { key: ORACLE_SETTING_KEYS.host, value: '10.0.0.9' },
      { key: ORACLE_SETTING_KEYS.password, value: encryptSecret('db-pass') },
    ] as any);
    const service = new OracleService();
    const config = await service.resolveConfig();
    expect(config.host).toBe('10.0.0.9');
    expect(config.password).toBe('db-pass');
    expect(config.sources).toMatchObject({ host: 'settings', port: 'env' });

    const info = await service.getConnectionInfo();
    expect(info).not.toHaveProperty('password');
    expect(info.hasPassword).toBe(true);
  });
});
