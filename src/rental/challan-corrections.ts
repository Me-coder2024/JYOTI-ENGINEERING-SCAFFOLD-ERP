import {clearAllocations,writeAllocations,writeChallanRows} from './challan-storage';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {transaction} from '@/lib/db';
import {AccessError,can,type User} from '@/shared/access';
import {addDays,daysBetween,day,today,timelines,type Movement} from '@/lib/engine';
import {challanKey} from './challan-groups';
const schema=z.object({id:z.string().uuid(),action:z.enum(['EDIT','DELETE']),reason:z.string().trim().min(3).max(2000),versions:z.array(z.object({id:z.string().uuid(),revision:z.number().int()})).min(1),date:z.string().refine(v=>{try{day(v);return true;}catch{return false;}}).optional(),note:z.string().trim().max(10000).default(''),vehicle_no:z.string().trim().max(40).default(''),contact_phone:z.string().trim().max(40).default(''),delivery_site:z.string().trim().max(2000).default(''),lines:z.array(z.object({id:z.string().uuid().optional(),item_id:z.string().uuid(),quantity:z.coerce.number().int().positive().max(10000000),damaged_quantity:z.coerce.number().int().nonnegative().default(0),rental_rate:z.coerce.number().min(0).max(99999999).nullable().optional(),stock_type:z.enum(['Rent','New Rent']).default('Rent')})).max(100).optional()});
export async function correctChallan(user:User,input:unknown){
 const d=schema.parse(input);
 if(!can(user,'challans',d.action==='DELETE'?'delete':'edit'))throw new AccessError('Challan permission required.',403);
 return transaction(async db=>{
  await db.query('SELECT pg_advisory_xact_lock(914712)');
  const first=(await db.query('SELECT * FROM movements WHERE id=$1',[d.id])).rows[0];
  if(!first)throw new AccessError('Challan no longer exists. Refresh the list.',409);
  const all=(await db.query('SELECT * FROM movements WHERE customer_id=$1 ORDER BY date,created_at,id FOR UPDATE',[first.customer_id])).rows;
  const old=all.filter(m=>challanKey(m)===challanKey(first)),ids=new Set(old.map(m=>m.id));
  if(old.length!==d.versions.length||old.some(m=>!d.versions.some(v=>v.id===m.id&&v.revision===m.revision)))throw new AccessError('This challan has changed. Reopen it before saving.',409);
  if(d.action==='EDIT'&&(!d.date||d.date>today()||!d.lines?.length))throw new AccessError('Choose a valid date and at least one item.');
  const earliest=d.date&&d.date<first.date?d.date:first.date;
  const locked=(await db.query("SELECT invoice_no FROM invoices WHERE customer_id=$1 AND status='FINAL' AND period_end >= $2 AND (snapshot->>'billing_scope'='company' OR COALESCE(snapshot->>'site_name','')=$3) LIMIT 1",[first.customer_id,earliest,first.site_name||''])).rows[0];
  if(locked)throw new AccessError('This challan affects finalized invoice '+locked.invoice_no+'. Use an accounting adjustment.',409);
  const next:any[]=[],batch=first.challan_id||randomUUID();
  if(d.action==='EDIT'){
   const existingIds=d.lines!.flatMap(l=>l.id?[l.id]:[]);
   if(new Set(existingIds).size!==existingIds.length)throw new AccessError('Each saved challan line can only be included once.');
   const customer=(await db.query('SELECT locking_days FROM customers WHERE id=$1',[first.customer_id])).rows[0];
   const itemIds=[...new Set(d.lines!.map(l=>l.item_id))];
   const items=new Map((await db.query(`SELECT i.id,i.material_value,i.active,
     (SELECT r.rate FROM rates r WHERE r.item_id=i.id AND r.effective_from<=$2 ORDER BY r.effective_from DESC LIMIT 1) AS standard
     FROM items i WHERE i.id=ANY($1::uuid[])`,[itemIds,d.date])).rows.map(i=>[i.id,i]));
   // The locked history is already ordered by date, creation time and id.
   const remembered=new Map<string,string>();
   for(const m of all)if(m.date<=d.date!&&m.type==='DISPATCH'&&m.rental_rate!=null&&!m.rate_pending)
     remembered.set(m.item_id,m.rental_rate);
   let nextCreatedAt=all.reduce((ms,m)=>m.date===d.date?Math.max(ms,m.created_at.getTime()+1):ms,Date.now());
   for(const line of d.lines!){
    const previous=line.id?old.find(m=>m.id===line.id):undefined;
    if(line.id&&!previous)throw new AccessError('An item does not belong to this challan.');
    if(previous&&previous.item_id!==line.item_id)throw new AccessError('Remove the old item and add a new line to change material.');
    const item=items.get(line.item_id);
    if(!item||(!previous&&first.type==='DISPATCH'&&!item.active))throw new AccessError('Choose an active material.');
    if(line.damaged_quantity>line.quantity||(first.type==='DISPATCH'&&line.damaged_quantity))throw new AccessError('Damaged pieces must be part of a return.');
    if(line.damaged_quantity&&Number(previous?.damage_price??item.material_value)<=0)throw new AccessError('Set the material replacement price before recording damage.');
    if(!can(user,'challan_rates','edit')&&line.rental_rate!=null&&(previous?.rental_rate==null||Number(line.rental_rate)!==Number(previous.rental_rate)))throw new AccessError('Challan rate entry permission is required.',403);
    const rate=first.type==='DISPATCH'?(line.rental_rate??(previous?previous.rental_rate:remembered.get(line.item_id)??item.standard)??null):null;
    const ratePending=first.type==='DISPATCH'&&(previous?(previous.rate_pending&&rate===null):rate===null);
    next.push({...first,...previous,...line,id:previous?.id||randomUUID(),date:d.date,reference:first.reference,challan_id:batch,revision:(previous?.revision??-1)+1,note:d.note,vehicle_no:d.vehicle_no,contact_phone:d.contact_phone,delivery_site:d.delivery_site,damage_price:previous?.damage_price??item.material_value,rental_rate:rate,rate_pending:ratePending,lock_until:first.type==='DISPATCH'?addDays(d.date!,previous?daysBetween(previous.date,previous.lock_until):customer.locking_days):null,created_at:previous?.created_at||new Date(nextCreatedAt++)});
   }
  }
  const affected=[...new Set([...old,...next].map(m=>m.item_id))],revised=[...all.filter(m=>!ids.has(m.id)),...next];
  const allocations=[];
  for(const item of affected){try{allocations.push(...timelines(revised.filter(m=>m.item_id===item).map(m=>({...m,created_at:m.created_at.toISOString()})) as Movement[]).allocations);}catch(e){throw new AccessError('This change would invalidate a later return: '+(e as Error).message,409);}}
  await clearAllocations(db,first.customer_id,affected);
  const updated=new Map(next.map(m=>[m.id,m]));
  const removed=old.filter(m=>!updated.has(m.id)).map(m=>m.id);
  if(removed.length){
   await db.query('DELETE FROM dispatch_lots WHERE id=ANY($1::uuid[])',[removed]);
   await db.query('DELETE FROM movements WHERE id=ANY($1::uuid[])',[removed]);
  }
  await writeChallanRows(db,next,true);
  await writeAllocations(db,allocations);
  const revisions=old.map(m=>({movement_id:m.id,action:updated.has(m.id)?'EDIT':'DELETE',before_record:m,after_record:updated.get(m.id)||null}));
  await db.query(`INSERT INTO rental_movement_revisions(movement_id,user_id,action,reason,before_record,after_record)
    SELECT movement_id,$1,action,$2,before_record,COALESCE(after_record,'null'::jsonb)
    FROM jsonb_to_recordset($3::jsonb) AS r(movement_id uuid,action text,before_record jsonb,after_record jsonb)`,
    [user.id,d.reason,JSON.stringify(revisions)]);
  await db.query('INSERT INTO erp_audit(user_id,action,entity_id,details) VALUES($1,$2,$3,$4)',[user.id,'CHALLAN_'+d.action,first.id,JSON.stringify({reason:d.reason,before:old,after:next})]);
  return {ok:true,reference:first.reference};
 });
}
