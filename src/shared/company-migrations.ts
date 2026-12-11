import {readFile,readdir} from 'node:fs/promises';
import type pg from 'pg';
import {companySchema} from './company-context';

// Split checked-in PostgreSQL scripts, respecting strings, comments and function bodies.
export function sqlStatements(sql:string){
 const parts:string[]=[];let start=0,quote='',dollar='',line=false,block=false;
 for(let i=0;i<sql.length;i++){
  const c=sql[i],n=sql[i+1];
  if(line){if(c==='\n')line=false;continue;}
  if(block){if(c==='*'&&n==='/'){block=false;i++;}continue;}
  if(dollar){if(sql.startsWith(dollar,i)){i+=dollar.length-1;dollar='';}continue;}
  if(quote){if(c===quote){if(n===quote)i++;else quote='';}continue;}
  if(c==='-'&&n==='-'){line=true;i++;continue;}if(c==='/'&&n==='*'){block=true;i++;continue;}
  if(c==="'"||c==='"'){quote=c;continue;}
  if(c==='$'){const m=sql.slice(i).match(/^\$(?:[a-zA-Z_][a-zA-Z_0-9]*)?\$/);if(m){dollar=m[0];i+=dollar.length-1;continue;}}
  if(c===';'){parts.push(sql.slice(start,i+1));start=i+1;}
 }
 if(sql.slice(start).trim())parts.push(sql.slice(start));return parts;
}
const identity='(?:erp_users|erp_roles|erp_sessions|erp_login_attempts)';
export function tenantSql(sql:string){
 return sqlStatements(sql).filter(statement=>{
  const plain=statement.replace(/--[^\n]*/g,'').trim();
  return !new RegExp('^(?:CREATE TABLE(?: IF NOT EXISTS)?|ALTER TABLE)\\s+'+identity+'\\b','i').test(plain)
   && !(/^DO\s+\$/i.test(plain)&&/REVOKE ALL ON erp_roles/.test(plain));
 }).map(s=>s.replace(new RegExp('REFERENCES\\s+('+identity+')\\b','g'),'REFERENCES public.$1')).join('\n');
}
export async function migrateCompany(db:pg.PoolClient,schema:string){
 if(schema==='public')throw Error('Use the main migration runner for the original company');
 await db.query(`SET LOCAL search_path TO ${companySchema(schema)}`);
 await db.query('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
 const applied=new Set((await db.query('SELECT name FROM schema_migrations')).rows.map(r=>r.name));
 for(const file of (await readdir('db')).filter(f=>/^\d+.*\.sql$/.test(f)).sort()){
  if(applied.has(file))continue;
  // Directory/memberships are global, and are migrated by the public schema only.
  if(file!=='013_companies.sql')await db.query(tenantSql(await readFile('db/'+file,'utf8')));
  await db.query('INSERT INTO schema_migrations(name) VALUES($1)',[file]);
 }
 for(const file of ['schema.sql','production.sql','accounting.sql']){
  const key='manufacturing/'+file;if(applied.has(key))continue;
  await db.query(tenantSql(await readFile(key,'utf8')));
  await db.query('INSERT INTO schema_migrations(name) VALUES($1)',[key]);
 }
 // New tables are server-only, including on hosts with permissive default grants.
 await db.query(`REVOKE ALL ON SCHEMA ${companySchema(schema)} FROM PUBLIC`);
 for(const role of ['anon','authenticated'])if((await db.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).rowCount){
  await db.query(`REVOKE ALL ON SCHEMA ${companySchema(schema)} FROM ${role}`);
  await db.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${companySchema(schema)} FROM ${role}`);
  await db.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${companySchema(schema)} FROM ${role}`);
 }
}
