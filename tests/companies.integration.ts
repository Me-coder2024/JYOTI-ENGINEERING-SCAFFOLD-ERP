import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
if(!process.env.TEST_DATABASE_URL||!['127.0.0.1','localhost'].includes(new URL(process.env.TEST_DATABASE_URL).hostname))throw Error('Local TEST_DATABASE_URL required');
const admin=new pg.Client({connectionString:process.env.TEST_DATABASE_URL});await admin.connect();
const database='companies_'+randomUUID().replaceAll('-','');await admin.query(`CREATE DATABASE "${database}"`);
const url=new URL(process.env.TEST_DATABASE_URL);url.pathname='/'+database;process.env.DATABASE_URL=url.toString();
const {pool,globalPool,transaction}=await import('../src/lib/db');
let server:ReturnType<typeof spawn>|undefined;
try{
 for(const f of (await readdir('db')).filter(f=>/^\d+.*\.sql$/.test(f)).sort())await pool.query(await readFile('db/'+f,'utf8'));
 const owner={id:randomUUID(),name:'Owner',login:'owner',role:'OWNER' as const,is_active:true};
 const staff={id:randomUUID(),name:'Staff',login:'staff',role:'RENTAL_STAFF' as const,is_active:true};
 for(const u of [owner,staff])await pool.query('INSERT INTO erp_users(id,name,login,password_hash,role) VALUES($1,$2,$3,\'unused\',$4)',[u.id,u.name,u.login,u.role]);
 await pool.query("INSERT INTO company(id,name) VALUES(1,'Original company')");
 const service=await import('../src/lib/service');
 const {companyContext}=await import('../src/shared/company-context');
 const {createCompany,resolveCompany,listCompanies,saveCompanyMembers,defaultCompanyId}=await import('../src/shared/companies');
 const {deleteRecord}=await import('../src/rental/delete-record');
 const {saveAccountingSettings,postVoucher,saveLedger}=await import('../src/rental/accounting');
 const customer=await service.saveCustomer({name:'Original customer',address:'Registered address',locking_days:0,deposit:500,sites:['Site A']});
 const item=await service.saveItem({name:'Pipe',material_value:100,rate:1,effective_from:'2026-01-01'});
 await service.saveMovement({customer_id:customer.id,site_name:'Site A',date:'2026-01-01',type:'DISPATCH',lines:[{item_id:item.id,quantity:10}]});
 await saveAccountingSettings(owner,{company_name:'Original company',financial_year_start:'2026-01-01',closed_through:''});
 const makeInvoice=()=>service.createInvoice({customer_id:customer.id,period_start:'2026-01-01',period_end:'2026-01-03',gst_percent:18});
 const invoice:any=await makeInvoice();
 // Drafts from before company branding migration must still finalize unchanged.
 await pool.query("UPDATE invoices SET snapshot=snapshot #- '{company,use_default_branding}' WHERE id=$1",[invoice.id]);
 await service.finalizeInvoice(invoice.id,owner);
 const original=(await pool.query('SELECT * FROM rental_acc_vouchers WHERE source_invoice_id=$1',[invoice.id])).rows[0];assert.ok(original);
 const copied=await createCompany(owner,{id:randomUUID(),name:'Copied company',source_id:defaultCompanyId,copy_customers:true,copy_items:true});
 const blank=await createCompany(owner,{id:randomUUID(),name:'Blank company',source_id:defaultCompanyId});
 const copySchema=(await resolveCompany(owner,copied.id)).schema_name,blankSchema=(await resolveCompany(owner,blank.id)).schema_name;
 await assert.rejects(()=>resolveCompany(staff,copied.id),/access/);
 await assert.rejects(()=>createCompany(staff,{name:'Forbidden'}),/owner/);
 await assert.rejects(()=>resolveCompany(owner,'public; DROP SCHEMA public'),/Invalid/);
 await saveCompanyMembers(owner,{id:copied.id,member_ids:[staff.id]});assert.equal((await listCompanies(staff)).length,2);
 await companyContext.run(copySchema,async()=>{
  const state=await service.state();assert.equal(state.company.name,'Copied company');assert.equal(state.customers.length,1);assert.equal(Number(state.customers[0].deposit),0);assert.deepEqual(state.customers[0].sites,['Site A']);assert.equal(state.items.length,1);assert.equal(state.rates.length,1);assert.equal(state.movements.length,0);assert.equal(state.invoices.length,0);
  for(const t of ['rental_acc_vouchers','mfg_sales_invoices','mfg_stock_journal'])assert.equal((await pool.query('SELECT count(*)::int n FROM '+t)).rows[0].n,0);
  assert.equal((await pool.query('SELECT * FROM invoices WHERE id=$1',[invoice.id])).rowCount,0);
  await service.saveCustomer({id:customer.id,name:'Changed only in copy',locking_days:0});
  await service.saveMovement({customer_id:customer.id,site_name:'Site A',date:'2026-01-01',type:'DISPATCH',lines:[{item_id:item.id,quantity:2}]});
  const ownInvoice:any=await makeInvoice();assert.equal(ownInvoice.invoice_no,invoice.invoice_no);
  await service.finalizeInvoice(ownInvoice.id,owner);
  await deleteRecord(owner,{kind:'invoice',id:ownInvoice.id,reason:'Test independent deletion'});
 });
 await companyContext.run(blankSchema,async()=>{const s=await service.state();assert.equal(s.customers.length,0);assert.equal(s.items.length,0);});
 assert.equal((await pool.query('SELECT name FROM customers WHERE id=$1',[customer.id])).rows[0].name,'Original customer');
 assert.equal((await pool.query('SELECT status FROM invoices WHERE id=$1',[invoice.id])).rows[0].status,'FINAL');
 await Promise.all(Array.from({length:12},(_,i)=>companyContext.run(i%2?copySchema:blankSchema,async()=>{
  const r=await pool.query('SELECT name FROM company');assert.equal(r.rows[0].name,i%2?'Copied company':'Blank company');
 })));
 await assert.rejects(()=>companyContext.run(copySchema,()=>transaction(async()=>{throw Error('rollback check');})),/rollback check/);
 assert.equal((await globalPool.query('SHOW search_path')).rows[0].search_path,'"$user", public');
 // Receipt allocations protect finals. A reversed receipt releases them.
 const bank=await saveLedger(owner,{name:'Bank',group_name:'Bank Accounts',party_details:{},is_active:true});
 const debtor=(await pool.query('SELECT id FROM rental_acc_ledgers WHERE customer_id=$1',[customer.id])).rows[0];
 const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
 const receipt=await postVoucher(owner,{id:randomUUID(),type:'Receipt',date:today,narration:'Test receipt',lines:[{ledger_id:bank.id,debit:1,credit:0},{ledger_id:debtor.id,debit:0,credit:1}],details:{allocations:[{invoice_id:invoice.id,amount:1}]}});
 await assert.rejects(()=>deleteRecord(owner,{kind:'invoice',id:invoice.id,reason:'Paid invoice test'}),/allocated payments/);
 await postVoucher(owner,{id:randomUUID(),type:'Journal',date:today,narration:'Reverse receipt for test',reverses_id:receipt.id,lines:[{ledger_id:bank.id,debit:0,credit:1},{ledger_id:debtor.id,debit:1,credit:0}]});
 const result=await deleteRecord(owner,{kind:'invoice',id:invoice.id,reason:'Customer requested replacement'});assert.equal(result.deleted,true);
 const deleted=(await pool.query('SELECT * FROM invoices WHERE id=$1',[invoice.id])).rows[0];assert.equal(deleted.status,'DELETED');assert.equal(deleted.deletion_reason,'Customer requested replacement');
 const reversal=(await pool.query('SELECT * FROM rental_acc_vouchers WHERE reverses_id=$1',[original.id])).rows[0];assert.ok(reversal);assert.equal(reversal.total,original.total);for(let i=0;i<original.lines.length;i++){assert.equal(reversal.lines[i].debit,original.lines[i].credit);assert.equal(reversal.lines[i].credit,original.lines[i].debit);}
 assert.equal((await deleteRecord(owner,{kind:'invoice',id:invoice.id,reason:'Repeat request'})).repeated,true);
 await assert.rejects(()=>pool.query('DELETE FROM invoices WHERE id=$1',[invoice.id]),/immutable/);
 assert.equal((await service.state()).invoices.length,0);
 const replacement:any=await makeInvoice();assert.notEqual(replacement.invoice_no,invoice.invoice_no);await service.finalizeInvoice(replacement.id,owner);
 await saveAccountingSettings(owner,{company_name:'Original company',financial_year_start:'2026-01-01',closed_through:today});
 await assert.rejects(()=>deleteRecord(owner,{kind:'invoice',id:replacement.id,reason:'Closed period test'}),/closed accounting period/);
 await saveCompanyMembers(owner,{id:copied.id,member_ids:[]});await assert.rejects(()=>resolveCompany(staff,copied.id),/access/);

 if(process.argv.includes('--http')){
  const auth=await import('../src/shared/auth-server');
  for(const u of [owner,staff])await pool.query('UPDATE erp_users SET password_hash=$1 WHERE id=$2',[await auth.passwordHash('OnlyForLocalTest123'),u.id]);
  server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','3017'],{env:{...process.env,SESSION_SECRET:'isolated-company-test-secret-at-least-32-characters'},stdio:'ignore'});
  const base='http://127.0.0.1:3017';let ready=false;for(let i=0;i<80;i++){try{if((await fetch(base+'/login')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,250));}assert.ok(ready,'HTTP test server starts');
  async function login(user:string){const r=await fetch(base+'/api/shared/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({login:user,password:'OnlyForLocalTest123'})});assert.equal(r.status,200);return r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');}
  const cookie=await login('owner'),staffCookie=await login('staff');
  const headers={Cookie:cookie,'x-erp-company':copied.id};
  assert.equal((await fetch(base+'/api/companies')).status,401);
  const directory=await fetch(base+'/api/companies',{headers});assert.equal(directory.status,200);assert.equal((await directory.json()).companies.length,3);
  const state=await fetch(base+'/api/state',{headers});assert.equal(state.status,200);assert.equal((await state.json()).company.name,'Copied company');
  assert.equal((await fetch(base+'/api/state',{headers:{Cookie:staffCookie,'x-erp-company':copied.id}})).status,403);
  assert.equal((await fetch(base+'/api/invoices/'+replacement.id+'/pdf?company='+blank.id,{headers:{Cookie:cookie}})).status,404);
  const post=(data:unknown,who=cookie)=>fetch(base+'/api/companies',{method:'POST',headers:{Cookie:who,'Content-Type':'application/json',Origin:base},body:JSON.stringify(data)});
  assert.equal((await post({action:'create',id:randomUUID(),name:'Forbidden',source_id:defaultCompanyId},staffCookie)).status,403);
  assert.equal((await post({action:'switch',id:copied.id},staffCookie)).status,403);
  const switched=await post({action:'switch',id:blank.id});assert.equal(switched.status,200);const selection=switched.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  // An old tab's explicit header remains bound to its original company after a switch.
  const oldTab=await fetch(base+'/api/state',{headers:{Cookie:cookie+'; '+selection,'x-erp-company':copied.id}});assert.equal((await oldTab.json()).company.name,'Copied company');
  const created=await post({action:'create',id:randomUUID(),name:'HTTP company',source_id:defaultCompanyId,copy_customers:true,copy_items:false});assert.equal(created.status,200);const createdId=(await created.json()).id;
  const httpState=await fetch(base+'/api/state',{headers:{Cookie:cookie,'x-erp-company':createdId}});const body=await httpState.json();assert.equal(body.company.name,'HTTP company');assert.equal(body.customers.length,1);assert.equal(body.items.length,0);
  const csrf=await fetch(base+'/api/companies',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json',Origin:'https://untrusted.invalid'},body:JSON.stringify({action:'switch',id:blank.id})});assert.equal(csrf.status,403);
  console.log('PASS: HTTP company create/switch, staff denial, scoped PDF lookup, stale-tab isolation and same-origin protection');
 }
 console.log('PASS: separate companies, access, copying, independent numbering, concurrent isolation, paid/closed invoice protection, exact reversals and immutable history');
}finally{if(server){server.kill('SIGTERM');await new Promise<void>(r=>server!.once('exit',()=>r()));}await globalPool.end();await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);await admin.end();}
