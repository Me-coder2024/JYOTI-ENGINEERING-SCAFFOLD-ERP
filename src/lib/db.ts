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
g.rentalPool = globalPool;
export async function globalTransaction<T>(fn: (db: pg.PoolClient) => Promise<T>, readOnly = false) {
  const db = await globalPool.connect();
  try { await db.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN'); const value = await fn(db); await db.query('COMMIT'); return value; }
  catch (error) { await db.query('ROLLBACK'); throw error; } finally { db.release(); }
}

// Never persist a tenant search_path on a pooled connection.
export async function transaction<T>(fn:(db:pg.PoolClient)=>Promise<T>,readOnly=false){
 return globalTransaction(async db=>{
  await db.query(`SET LOCAL search_path TO ${companySchema(companyContext.getStore()||'public')}`);
  return fn(db);
 },readOnly);
}
export const pool = {
 async query<R extends pg.QueryResultRow=any>(sql:string|pg.QueryConfig,values?:any[]):Promise<pg.QueryResult<R>>{
  if(!companyContext.getStore())return globalPool.query<R>(sql,values);
  return transaction(db=>db.query<R>(sql,values));
 },
 connect(){if(companyContext.getStore())throw Error('Use transaction() for company connections');return globalPool.connect();},
 end(){return globalPool.end();}
};
