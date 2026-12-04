import assert from 'node:assert/strict';
import mariadb from 'mariadb';
import { parseMysqlUrl } from '../src/lib/database-url';

// 仅连接调用方明确提供的独立测试实例，绝不回落到应用的 DATABASE_URL。
const url = process.env.DB_AUTH_TEST_URL;
if (!url) throw new Error('请提供独立测试实例的 DB_AUTH_TEST_URL');
const options = { ...parseMysqlUrl(url), connectTimeout: 5000, socketTimeout: 5000 };
const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN';

let rejected = '';
try {
  const oldPolicy = await mariadb.createConnection({ ...options, allowPublicKeyRetrieval: false });
  await oldPolicy.end();
} catch (error) { rejected = errorCode(error); }
assert.equal(rejected, 'ER_CANNOT_RETRIEVE_RSA_KEY', '测试账号必须处于需要公钥的完整认证状态，不能以缓存命中代替冷认证');

const connection = await mariadb.createConnection(options);
try {
  const rows = await connection.query('SELECT 1 AS ok, VERSION() AS version');
  assert.equal(Number(rows[0].ok), 1);
  console.log(`[db-auth] ${process.env.DB_AUTH_TEST_STAGE ?? 'cold-start'}：MySQL ${rows[0].version} 完整认证通过，无需新增连接参数`);
} finally { await connection.end(); }

// 独立测试实例使用自动生成的自签证书；显式 TLS 校验必须拒绝，不能静默改用非 TLS。
let tlsRejected = '';
try {
  const tls = await mariadb.createConnection({ ...options, ssl: { rejectUnauthorized: true } });
  await tls.end();
} catch (error) { tlsRejected = errorCode(error); }
assert.match(tlsRejected, /CERT|SSL|TLS|UNABLE_TO_VERIFY/, '已有 TLS 证书校验不可被公钥获取或非 TLS 回退绕过');
console.log('[db-auth] 显式 TLS 的不可信证书仍被拒绝');
