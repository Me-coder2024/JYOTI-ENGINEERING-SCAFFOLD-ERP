import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import pg from 'pg';
import {groupChallans} from '../src/rental/challan-groups';
import {today} from '../src/lib/engine';
import type {User} from '../src/shared/access';

// Repeatable, synthetic local regression check. Query counts are independent of hardware and latency.
const base=process.env.TEST_DATABASE_URL;
if(!base||!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Local TEST_DATABASE_URL required.');
const admin=new pg.Client({connectionString:base});
await admin.connect();
const name='erp_performance_'+randomUUID().replaceAll('-','');
await admin.query(`CREATE DATABASE "${name}"`);
const url=new URL(base);
url.pathname='/'+name;
process.env.DATABASE_URL=url.toString();
const {globalPool}=await import('../src/lib/db');
const {companyContext}=await import('../src/shared/company-context');
const service=await import('../src/lib/service');
const {accountingState}=await import('../src/rental/accounting');
const {correctChallan}=await import('../src/rental/challan-corrections');
const originalQuery=pg.Client.prototype.query;
let queries=0;
async function measure<T>(label:string,get:()=>Promise<T>) {
 queries=0;
 const result=await get();
 const calls=queries;
 console.log(`${label}: ${calls} database calls, ${Buffer.byteLength(JSON.stringify(result))} response bytes`);
 return {result,calls};
}
try{
 for(const f of (await readdir('db')).filter(f=>/^\d.*sql$/.test(f)).sort())await globalPool.query(await readFile('db/'+f,'utf8'));
 const owner:User={id:randomUUID(),role:'OWNER',is_active:true,name:'Test owner',login:'owner'};
 const staff:User={...owner,id:randomUUID(),role:'RENTAL_STAFF',name:'Staff',login:'staff'};
 await globalPool.query("INSERT INTO erp_users(id,name,login,password_hash,role) VALUES($1,'Test owner','owner','unused','OWNER')",[owner.id]);
 const marker='private-bank-marker';
 await globalPool.query("INSERT INTO company(id,name,logo,bank_account) VALUES(1,'Test ERP',repeat('x',300000),$1)",[marker]);
 const customer=await service.saveCustomer({name:'Customer',address:'Registered',locking_days:5});
 const items=(await globalPool.query(`INSERT INTO items(id,name,material_value)
   SELECT gen_random_uuid(),'Item '||n,100 FROM generate_series(1,100) AS n RETURNING id`)).rows;
 const lines=items.map((i,index)=>({item_id:i.id,quantity:10,rental_rate:(index+1)/100}));
 const onDate=today();
 await globalPool.query('UPDATE rental_acc_accounting_settings SET company_name=$1,financial_year_start=$2 WHERE id=1',['Test ERP',onDate]);
 const dispatch={type:'DISPATCH',customer_id:customer.id,date:onDate,delivery_site:'Dispatch location',lines};
 const invoice={customer_id:customer.id,period_start:onDate,period_end:onDate,gst_percent:18};
 pg.Client.prototype.query=function(this:pg.Client,...args:any[]){
   ++queries;
   return (originalQuery as any).apply(this,args);
 } as typeof originalQuery;
 await companyContext.run('public',async()=>{
   const one=await measure('Single-line dispatch',()=>service.saveMovement({...dispatch,lines:[lines[0]]}));
   const oneInvoice=await measure('Single-item invoice',()=>service.createInvoice(invoice,true));
   const many=await measure('100-line dispatch',()=>service.saveMovement(dispatch));
   assert.equal(one.calls,many.calls);
   const manyInvoice=await measure('100-item invoice',()=>service.createInvoice(invoice,true));
   assert.equal(oneInvoice.calls,manyInvoice.calls);
   assert.ok(!JSON.stringify(manyInvoice.result).includes(marker));
   assert.ok(Buffer.byteLength(JSON.stringify(manyInvoice.result))<50000);
   assert.equal((manyInvoice.result as any).lines.length,100);
   const created=(await globalPool.query('SELECT * FROM movements WHERE challan_id=$1',[many.result.challan_id])).rows;
   const change=await measure('100-line edit',()=>correctChallan(owner,{
     id:created[0].id,action:'EDIT',date:onDate,delivery_site:'Corrected delivery address',reason:'Local load check',
     versions:created.map(({id,revision})=>({id,revision})),lines:created.map(({id,item_id,quantity})=>({id,item_id,quantity}))
   }));
   assert.ok(change.calls<20);
   assert.equal((await globalPool.query('SELECT count(*)::int AS n FROM rental_movement_revisions')).rows[0].n,100);
   const duplicate=await service.saveMovement({...dispatch,lines:[{...lines[0],rental_rate:3},{...lines[0],rental_rate:4}]});
   assert.deepEqual(duplicate.previews.map(p=>p.before),[20,30]);
   assert.deepEqual(duplicate.previews.map(p=>p.rental_rate),['3.0000','4.0000']);
   const returned=await measure('100-line return',()=>service.saveMovement({...dispatch,type:'RETURN',
      lines:lines.map(l=>({item_id:l.item_id,quantity:3}))}));
   assert.equal(returned.result.previews.length,100);
   assert.equal((await globalPool.query('SELECT count(*)::int AS n FROM return_allocations')).rows[0].n,100);
   for(let i=0;i<4;i++)await service.saveMovement({...dispatch,lines:[lines[1]]});
   const draft=await service.createInvoice(invoice) as {id:string};
   await service.finalizeInvoice(draft.id,owner);
   await service.saveQuotation({date:onDate,customer_id:customer.id,deposit:0,terms:'Test',lines:lines.map(l=>({...l,rate:l.rental_rate}))});
   const complete=await service.state();
   const {result:gateway,calls}=await measure('Gateway',()=>service.gatewaySummary(owner));
   assert.equal(calls,1);
   assert.equal(groupChallans(gateway.movements).length,5);
   const ids=(rows:Record<string,any>[])=>groupChallans([...rows].reverse()).slice(0,5).flat().map(m=>m.id);
   assert.deepEqual(ids(gateway.movements),ids(complete.movements));
   assert.equal(gateway.stats!.quantity,complete.balances.reduce((n,b)=>n+b.physical,0));
   assert.equal(gateway.stats!.committed,300);
   assert.equal(gateway.stats!.committed,complete.balances.reduce((n,b)=>n+b.billable-b.physical,0));
   assert.equal(gateway.stats!.on_hire,gateway.stats!.quantity*100);
   assert.equal(gateway.stats!.outstanding,Number(complete.invoices[0].outstanding));
   const accounts=await measure('Accounts',accountingState);
   assert.equal(accounts.calls,1);
   assert.ok(!JSON.stringify(accounts.result).includes(marker));
   assert.ok(!JSON.stringify(accounts.result).includes('request_snapshot'));
   assert.equal(accounts.result.invoices[0].snapshot.customer.name,'Customer');
   assert.ok(!accounts.result.invoices[0].snapshot.lines);
   assert.ok(Buffer.byteLength(JSON.stringify(accounts.result))<20000);
   for(const section of ['gateway','inventory','customers','challans','challan_entry','invoices','material_ledger','quotations']){
     const {result,calls}=await measure(section,()=>service.workspaceState(owner,section));
     assert.equal(calls,1);
     assert.ok(!JSON.stringify(result).includes(marker));
     if(section==='challan_entry'){
       assert.equal(result.movements.length,0);
       assert.ok((result as any).customer_rates.length);
     }
     if(section==='invoices')assert.equal((result as any).delivery_sites[0].delivery_site,'Dispatch location');
     if(section==='customers')assert.equal(result.balances[0].physical,gateway.stats!.quantity);
   }
   await assert.rejects(service.workspaceState(staff,'invoices'),/denied/);
   const limited={...staff,role_permissions:{material_ledger:{view:true}}};
   const ledger:any=await service.workspaceState(limited,'material_ledger');
   assert.deepEqual(ledger.rates,[]);assert.deepEqual(ledger.customer_rates,[]);
   assert.equal(ledger.customers[0].address,undefined);
   assert.equal(ledger.items[0].material_value,undefined);
   assert.ok(!JSON.stringify(ledger).includes('rental_rate'));
   const noAccess=await service.gatewaySummary(staff);
   assert.equal(noAccess.stats,null);assert.deepEqual(noAccess.movements,[]);
   const saved=(await globalPool.query("SELECT count(*)::int AS n FROM audit_log WHERE action='MOVEMENT_CREATE'")).rows[0].n;
   assert.equal(saved,complete.movements.length);
 });
 console.log('PASS: constant database round trips, FIFO and duplicate rates, complete challans, company totals and scoped responses');
}finally{
 pg.Client.prototype.query=originalQuery;
 await globalPool.end();
 await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
 await admin.end();
}
