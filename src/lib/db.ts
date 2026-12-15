import {companyContext,companySchema} from '@/shared/company-context';
import pg from 'pg';
import { supabaseCa } from './supabase-ca';
pg.types.setTypeParser(1082, v => v);
const g = globalThis as unknown as { rentalPool?: pg.Pool };

function buildPoolConfig(): pg.PoolConfig {
  const raw = process.env.DATABASE_URL || '';
  const config: pg.PoolConfig = { connectionString: raw, max: process.env.VERCEL ? 2 : 8, idleTimeoutMillis: 10000, connectionTimeoutMillis: 15000 };
  // Hosted Supabase connections use a bundled public CA, never a workstation path.
  if (raw) {
    const url = new URL(raw);
    if (url.hostname.endsWith('.pooler.supabase.com') || url.hostname.endsWith('.supabase.co')) {
      // Supavisor transaction pooling avoids holding scarce session slots per function.
      if (process.env.VERCEL && url.hostname.endsWith('.pooler.supabase.com') && url.port === '5432') url.port = '6543';
      for (const key of ['sslrootcert','sslmode','sslcert','sslkey']) url.searchParams.delete(key);
      config.connectionString = url.toString();
      config.ssl = { ca: process.env.SUPABASE_CA_CERT || supabaseCa, rejectUnauthorized: true };
      config.connectionTimeoutMillis = 15000;
    }
  }
  return config;
}

export const globalPool = g.rentalPool || new pg.Pool(buildPoolConfig());
if (!g.rentalPool) {
  // An idle connection can be closed by the provider. Do not log connection strings or SQL.
  globalPool.on('error', () => console.error('Idle ERP database connection closed'));
  g.rentalPool = globalPool;
}
const readBegin = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
async function runTransaction<T>(fn: (db: pg.PoolClient) => Promise<T>, readOnly: boolean, setup = '') {
  const db = await globalPool.connect();
  let discard = false;
  try {
    await db.query((readOnly ? readBegin : 'BEGIN') + setup);
    const value = await fn(db);
    await db.query('COMMIT');
    return value;
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally { db.release(discard); }
}

export function globalTransaction<T>(fn: (db: pg.PoolClient) => Promise<T>, readOnly = false) {
  return runTransaction(fn, readOnly);
}

// Never persist a tenant search_path on a pooled connection.
function setCompany() {
  return `; SET LOCAL search_path TO ${companySchema(companyContext.getStore() || 'public')}`;
}

export function transaction<T>(fn: (db: pg.PoolClient) => Promise<T>, readOnly = false) {
  return runTransaction(fn, readOnly, setCompany());
}

// Fixed, server-owned SELECTs only. Use transaction() with parameters for any user input.
// One simple-protocol message keeps the whole screen on one consistent tenant snapshot
// without a round trip per table. pg.Pool discards the connection on a query error.
export async function readSnapshot<K extends string>(queries: Record<K, string | false>) {
  const keys = Object.keys(queries) as K[];
  const selected = keys.filter(key => queries[key]);
  const sql = [readBegin + setCompany(), ...selected.map(key => queries[key]), 'COMMIT'].join(';\n');
  const results = await globalPool.query(sql) as unknown as pg.QueryResult[];
  if (results.length !== selected.length + 3 || results.at(-1)?.command !== 'COMMIT')
    throw new Error('Incomplete database snapshot');
  const rows = {} as Record<K, pg.QueryResultRow[]>;
  let index = 2;
  for (const key of keys) rows[key] = queries[key] ? results[index++].rows : [];
  return rows;
}

export const pool = {
 async query<R extends pg.QueryResultRow=any>(sql:string|pg.QueryConfig,values?:any[]):Promise<pg.QueryResult<R>>{
  if(!companyContext.getStore())return globalPool.query<R>(sql,values);
  return transaction(db=>db.query<R>(sql,values));
 },
 connect(){if(companyContext.getStore())throw Error('Use transaction() for company connections');return globalPool.connect();},
 end(){return globalPool.end();}
};
