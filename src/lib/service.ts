import {discountedTotals} from '@/rental/invoice-discount';
import {roundInvoice} from '@/rental/invoice-rounding';
import {invoiceTax} from '@/rental/invoice-tax';
import Decimal from 'decimal.js';
import {postInvoice} from '@/rental/invoice-posting';
import {can,AccessError,demand,type User} from '@/shared/access';
import {paymentRowsSql,paymentSummary} from '@/rental/payments';
import {validGstin} from '@/rental/gst';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool, transaction } from './db';
import { addDays, balanceAt, damageAmount, day, money, rentalSegments, timelines, today, totals, type Movement } from './engine';

const text = z.string().trim().max(10000);
const date = z.string().refine(v => { try { day(v); return true; } catch { return false; } }, 'Enter a valid date');
const amount = z.coerce.number().min(0).max(999999999);
const uuid = z.string().uuid();
const siteList=z.array(z.string().trim().min(1).max(200)).max(100).refine(v=>new Set(v.map(s=>s.toLowerCase())).size===v.length,'Each site name must be unique.');
const customerSchema = z.object({ sites:siteList.optional(), id: uuid.optional(), name: text.min(1), address: text.default(''), gst_no: text.transform(v=>v.trim().toUpperCase()).refine(v=>!v||validGstin(v),'Enter a valid GSTIN including its check digit.').default(''), state_code: text.default('24'), contact_person: text.default(''), mobile: text.default(''), email: z.union([z.email(),z.literal('')]).default(''), locking_days: z.coerce.number().int().min(0).max(3650), deposit: amount.default(0), mailing_name: text.max(2000).optional(), country: text.max(2000).optional(), place_of_supply: text.max(2000).optional(), gst_registration: z.enum(['Unknown','Regular','Composition','Unregistered/Consumer']).optional() });
const itemSchema = z.object({ id: uuid.optional(), name: text.min(1), hsn: text.default('995457'), category: text.default('Scaffolding'), material_value: amount, weight: amount.default(0), active: z.boolean().default(true), rate: amount.optional(), effective_from: date.optional() });
const movementSchema = z.object({ contact_phone:text.max(40).default(''),delivery_site:text.max(2000).default(''), site_name:z.string().trim().max(200).default(''),legacy_site:z.boolean().default(false), customer_id: uuid, date, type: z.enum(['DISPATCH','RETURN']), note: text.default(''), reference: text.max(80).default(''), vehicle_no: text.max(40).default(''), lines: z.array(z.object({ stock_type:z.enum(['Rent','New Rent']).default('Rent'),item_id: uuid, quantity: z.coerce.number().int().positive().max(10000000), rental_rate: z.number().min(0).max(99999999).refine(v=>Math.abs(v*10000-Math.round(v*10000))<0.00001,'Use up to four decimal places.').optional(), damaged_quantity: z.coerce.number().int().min(0).default(0) })).min(1).max(100) });
async function audit(db: PoolClient, action: string, id: string, details: unknown) { await db.query('INSERT INTO audit_log(action,entity_id,details) VALUES($1,$2,$3)',[action,id,JSON.stringify(details)]); }
export async function state() {
 const results = await Promise.all([
 pool.query('SELECT * FROM company WHERE id=1'), pool.query("SELECT c.*, l.party_details->>'mailing_name' AS mailing_name,l.party_details->>'country' AS country,l.party_details->>'place_of_supply' AS place_of_supply,l.party_details->>'gst_registration' AS gst_registration FROM customers c LEFT JOIN rental_acc_ledgers l ON l.customer_id=c.id ORDER BY c.name"), pool.query('SELECT * FROM items ORDER BY name'), pool.query('SELECT * FROM rates ORDER BY effective_from'), pool.query('SELECT * FROM movements ORDER BY date,created_at,id'), pool.query("SELECT snapshot->>'billing_scope' AS billing_scope,COALESCE(snapshot->>'site_name','') AS site_name,id,invoice_no,customer_id,period_start,period_end,status,CASE WHEN status='DRAFT' THEN round(subtotal+gst_amount,0) ELSE grand_total END AS grand_total,damage_total,generated_at FROM invoices WHERE status<>'DELETED' ORDER BY generated_at DESC"), pool.query('SELECT * FROM quotations ORDER BY created_at DESC')]);
 const [company, customers, items, rates, movements, invoices, quotations] = results.map(r => r.rows);
 const balances = [],currentDay=today();
 const grouped=new Map<string,any[]>();
 for(const m of movements){const key=m.customer_id+':'+m.item_id;const group=grouped.get(key)||[];group.push({...m,created_at:m.created_at.toISOString()});grouped.set(key,group);}
 for(const ms of grouped.values()){
   const first=ms[0],t=timelines(ms);
   balances.push({customer_id:first.customer_id,item_id:first.item_id,physical:balanceAt(t.physical,currentDay),billable:balanceAt(t.billable,currentDay),pending:t.allocations.filter(a=>a.return_date<=currentDay&&a.billing_date>currentDay),last_movement:ms.at(-1).date});
 }
 const payments=(await pool.query(paymentRowsSql)).rows,byInvoice=new Map<string,any[]>();
 for(const p of payments){const group=byInvoice.get(p.invoice_id)||[];group.push(p);byInvoice.set(p.invoice_id,group);}
 const companyFinancials=(await pool.query(`SELECT l.customer_id,COALESCE(SUM((entry->>'debit')::numeric-(entry->>'credit')::numeric),0)::text AS balance,COALESCE(SUM(CASE WHEN v.type='Receipt' AND NOT EXISTS(SELECT 1 FROM rental_acc_vouchers reversed WHERE reversed.reverses_id=v.id) THEN (entry->>'credit')::numeric-(entry->>'debit')::numeric ELSE 0 END),0)::text AS received FROM rental_acc_ledgers l LEFT JOIN rental_acc_vouchers v ON true LEFT JOIN LATERAL jsonb_array_elements(v.lines) entry ON entry->>'ledger_id'=l.id::text WHERE l.customer_id IS NOT NULL GROUP BY l.customer_id`)).rows;
 return {customer_rates:movements.filter(m=>m.type==='DISPATCH'&&m.rental_rate!=null&&!m.rate_pending).map(({customer_id,item_id,date,rental_rate,created_at,id})=>({customer_id,item_id,date,rental_rate,created_at,id})),company_financials:companyFinancials,company:company[0],customers,items,rates,movements,invoices:invoices.map(i=>({...i,...paymentSummary(i.grand_total,byInvoice.get(i.id)||[])})),quotations,balances,today:currentDay};
}
export async function saveCustomer(input: unknown) {
 const d = customerSchema.parse(input), id=d.id||randomUUID();
 if(d.gst_no)d.state_code=d.gst_no.slice(0,2);
 return transaction(async db => {
 await db.query('SELECT pg_advisory_xact_lock(914715)');
 await db.query('SELECT id FROM customers WHERE id=$1 FOR UPDATE',[id]);
 if(d.sites){const used=(await db.query("SELECT DISTINCT site_name FROM movements WHERE customer_id=$1 AND site_name<>''",[id])).rows;if(used.some(r=>!d.sites!.includes(r.site_name)))throw new Error('A site used by existing challans cannot be removed or renamed. Add a new site instead.');}
 const previous=(await db.query('SELECT party_details FROM rental_acc_ledgers WHERE customer_id=$1',[id])).rows[0]?.party_details||{};
 await db.query(`INSERT INTO customers(id,name,address,gst_no,state_code,contact_person,mobile,email,locking_days,deposit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO UPDATE SET name=$2,address=$3,gst_no=$4,state_code=$5,contact_person=$6,mobile=$7,email=$8,locking_days=$9,deposit=$10`,[id,d.name,d.address,d.gst_no,d.state_code,d.contact_person,d.mobile,d.email,d.locking_days,d.deposit]); await db.query('UPDATE rental_acc_ledgers SET party_details=$2 WHERE customer_id=$1',[id,JSON.stringify({...previous,mailing_name:d.mailing_name?.trim()||d.name,address:d.address,gstin:d.gst_no,state:d.state_code,country:d.country??previous.country??'India',place_of_supply:d.place_of_supply??previous.place_of_supply??'',gst_registration:d.gst_registration??previous.gst_registration??'Unknown'})]); if(d.sites!==undefined)await db.query('UPDATE customers SET sites=$2 WHERE id=$1',[id,JSON.stringify(d.sites)]);await audit(db,'CUSTOMER_SAVE',id,d); return {id}; });
}
export async function saveItem(input: unknown) {
 const d=itemSchema.parse(input),id=d.id||randomUUID();
 return transaction(async db => {
   await db.query('SELECT pg_advisory_xact_lock(914712)');
   await db.query(`INSERT INTO items(id,name,hsn,category,material_value,weight,active) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET name=$2,hsn=$3,category=$4,material_value=$5,weight=$6,active=$7`,[id,d.name,d.hsn,d.category,d.material_value,d.weight,d.active]);
   if(d.rate!==undefined) {
     if(!d.effective_from) throw new Error('Choose an effective date for the new rate.');
     const locked=await db.query(`SELECT invoice_no FROM invoices WHERE status='FINAL' AND period_end >= $1 AND snapshot->'lines' @> $2::jsonb LIMIT 1`,[d.effective_from,JSON.stringify([{item_id:id}])]);
     if(locked.rows.length) throw new Error(`This rate affects finalized invoice ${locked.rows[0].invoice_no}. Use a later effective date or a credit/debit note.`);
     await db.query('INSERT INTO rates(id,item_id,effective_from,rate) VALUES($1,$2,$3,$4)',[randomUUID(),id,d.effective_from,d.rate]);
   }
   await audit(db,'ITEM_SAVE',id,d);return {id};
 });
}
async function checkFinal(db: PoolClient, customerId: string, start: string, site: string) {
 const locked=await db.query(`SELECT invoice_no FROM invoices WHERE customer_id=$1 AND status='FINAL' AND period_end >= $2 AND (snapshot->>'billing_scope'='company' OR COALESCE(snapshot->>'site_name','')=$3) LIMIT 1`,[customerId,start,site]);
 if(locked.rows.length) throw new Error(`This change affects invoice ${locked.rows[0].invoice_no}, already finalized — generate a credit/debit note instead. No change was saved.`);
}
export async function saveMovement(input: unknown, preview=false,user?:User) {
 const d=movementSchema.parse(input);
 if(user&&!can(user,'challan_rates','edit')&&d.lines.some(l=>l.rental_rate!==undefined))throw new AccessError('Challan rate entry permission is required.',403);
 if(d.date>today()) throw new Error('Future stock movements are not allowed.');
 return transaction(async db => {
   if (!preview) await db.query('SELECT pg_advisory_xact_lock(914712)');
   const c=(await db.query('SELECT * FROM customers WHERE id=$1' + (preview ? '' : ' FOR UPDATE'),[d.customer_id])).rows[0];
   if(!c) throw new Error('Customer not found.');
   const sites:string[]=c.sites||[];
   if(sites.length&&!sites.includes(d.site_name)&&!(d.type==='RETURN'&&d.legacy_site&&!d.site_name&&(await db.query("SELECT 1 FROM movements WHERE customer_id=$1 AND site_name='' LIMIT 1",[c.id])).rowCount))throw new Error('Select a valid customer site for this challan.');
   if(!sites.length&&d.site_name)throw new Error('This customer has no configured sites. Refresh the customer profile.');
   if(d.legacy_site&&(d.type!=='RETURN'||d.site_name))throw new Error('Existing unassigned stock is available only for inward challans.');
   await checkFinal(db,c.id,d.date,d.site_name);
   const challanId=randomUUID();
   const reference=d.reference || (preview?'Assigned on save':`${d.type==='DISPATCH'?'DC':'RC'}-${(await db.query("SELECT nextval('rental_challan_number_seq') AS n")).rows[0].n}`);
   const previews=[];
   const itemIds=d.lines.map(l=>l.item_id);
   const itemRows=(await db.query('SELECT * FROM items WHERE id=ANY($1::uuid[])',[itemIds])).rows;
   const history=(await db.query('SELECT * FROM movements WHERE customer_id=$1 AND item_id=ANY($2::uuid[]) ORDER BY date,created_at,id',[c.id,itemIds])).rows.map(m=>({...m,created_at:m.created_at.toISOString()}));
   const standardRates=d.type==='DISPATCH'?(await db.query('SELECT DISTINCT ON (item_id) item_id,rate FROM rates WHERE item_id=ANY($1::uuid[]) AND effective_from<=$2 ORDER BY item_id,effective_from DESC',[itemIds,d.date])).rows:[];
   const createdAt=Date.now();
   for(const [lineIndex,line] of d.lines.entries()) {
     const item=itemRows.find(i=>i.id===line.item_id);
     if(!item || (d.type==='DISPATCH'&&!item.active)) throw new Error('Choose an active item for dispatch.');
     if(line.damaged_quantity>line.quantity || (d.type==='DISPATCH'&&line.damaged_quantity)) throw new Error('Damaged quantity must be part of the returned quantity.');
     if(line.damaged_quantity && Number(item.material_value)<=0) throw new Error(`Set the original price for ${item.name} before recording damage.`);
     const ms=history.filter(m=>m.item_id===item.id);
     const id=randomUUID();
     let rentalRate:string|null=null;
     if(d.type==='DISPATCH') {
       const standard=standardRates.find(r=>r.item_id===item.id)?.rate;
       const remembered=ms.filter(m=>m.type==='DISPATCH'&&m.date<=d.date&&m.rental_rate!=null&&!m.rate_pending).at(-1)?.rental_rate;
       const chosen=line.rental_rate??remembered??standard;
       rentalRate=chosen==null?null:Number(chosen).toFixed(4);
     } else if(line.rental_rate!==undefined) throw new Error('Return rates come from the original dispatch and cannot be changed.');
     const m: Movement={id,item_id:item.id,site_name:d.site_name,date:d.date,type:d.type,quantity:line.quantity,rental_rate:rentalRate,rate_pending:d.type==='DISPATCH'&&rentalRate===null,lock_until:d.type==='DISPATCH'?addDays(d.date,c.locking_days):null,created_at:new Date(createdAt+lineIndex).toISOString(),damaged_quantity:line.damaged_quantity,damage_price:item.material_value,note:d.note};
     const built=timelines([...ms,m]);
     const deferred=built.allocations.filter(a=>a.return_id===id && a.billing_date>d.date);
     previews.push({item_id:item.id,name:item.name,before:balanceAt(timelines(ms.filter(r=>(r.site_name||'')===d.site_name)).physical,d.date),after:balanceAt(timelines([...ms,m].filter(r=>(r.site_name||'')===d.site_name)).physical,d.date),lock_until:m.lock_until,rental_rate:rentalRate,rate_pending:m.rate_pending,deferred,damage_total:damageAmount(line.damaged_quantity,item.material_value)});
     history.push({...m,customer_id:c.id});
     if(preview) continue;
     await db.query(`INSERT INTO movements(id,customer_id,item_id,date,type,quantity,lock_until,damaged_quantity,damage_price,note,rental_rate,reference,challan_id,vehicle_no,site_name,contact_phone,delivery_site,stock_type,created_at,rate_pending) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,[id,c.id,item.id,m.date,m.type,m.quantity,m.lock_until,line.damaged_quantity,item.material_value,d.note,rentalRate,reference,challanId,d.vehicle_no,d.site_name,d.contact_phone,d.delivery_site,line.stock_type,m.created_at,m.rate_pending]);
     if(m.type==='DISPATCH') await db.query('INSERT INTO dispatch_lots(id,customer_id,item_id,original_quantity,dispatch_date,lock_until) VALUES($1,$2,$3,$4,$5,$6)',[id,c.id,item.id,m.quantity,m.date,m.lock_until]);
     await db.query('DELETE FROM return_allocations WHERE return_id IN (SELECT id FROM movements WHERE customer_id=$1 AND item_id=$2)',[c.id,item.id]);
     if(built.allocations.length) await db.query('INSERT INTO return_allocations(return_id,lot_id,quantity,return_date,billing_date) SELECT return_id,lot_id,quantity,return_date,billing_date FROM jsonb_to_recordset($1::jsonb) AS a(return_id uuid,lot_id uuid,quantity integer,return_date date,billing_date date)',[JSON.stringify(built.allocations)]);
     await audit(db,'MOVEMENT_CREATE',id,{...m,customer_id:c.id});
   }
   return {previews,reference,challan_id:challanId};
 }, preview);
}
const invoiceSchema=z.object({invoice_date:date.optional(),expense_amount:z.coerce.number().min(0).max(999999999).refine(v=>new Decimal(v).decimalPlaces()<=2,'Use up to two decimal places for extra expense.').optional(),expense_reason:z.string().trim().max(1000).optional(),discount_amount:z.coerce.number().min(0).max(999999999).refine(v=>new Decimal(v).decimalPlaces()<=2,'Use up to two decimal places for the discount.').optional(),site_name:z.string().trim().max(200).optional(),customer_id:uuid,period_start:date,period_end:date,gst_percent:z.coerce.number().min(0).max(100),notes:text.default(''),document_details:z.object({ship_to:text.max(2000).default(''),delivery_note:text.max(200).default(''),delivery_date:z.union([date,z.literal('')]).default(''),payment_terms:text.max(200).default(''),reference:text.max(200).default(''),other_references:text.max(200).optional(),dispatch_document:text.max(200).default(''),dispatched_through:text.max(200).default(''),destination:text.max(200).default(''),lr_number:text.max(200).default(''),vehicle_no:text.max(200).default(''),delivery_terms:text.max(1000).default(''),place_of_supply:text.max(200).default(''),tax_mode:z.enum(['GST','CGST_SGST','IGST']).default('GST')}).prefault({})});
async function calculateInvoice(db: PoolClient, input: unknown) {
 const d=invoiceSchema.parse(input);
 if(d.invoice_date&&d.invoice_date>today())throw new Error('Invoice date cannot be in the future.');
 if(Number(d.expense_amount)>0&&!d.expense_reason)throw new Error('Enter a reason for the extra expense.');
 if(d.period_start>d.period_end) throw new Error('Period start must be before period end.');
 if(d.period_end>today()) throw new Error('Invoice period cannot end in the future. Choose today or an earlier date.');
 const customer=(await db.query("SELECT c.*,l.party_details->>'place_of_supply' AS place_of_supply FROM customers c LEFT JOIN rental_acc_ledgers l ON l.customer_id=c.id WHERE c.id=$1",[d.customer_id])).rows[0];
 if(!customer) throw new Error('Customer not found.');
 // Site administration is challan metadata, not a change to invoice billing data.
 // Keep pre-existing draft snapshots comparable after the additive migration.
 if(d.site_name&&!customer.sites?.includes(d.site_name))throw new Error('Select a valid customer site.');
 delete customer.sites;
 const company=(await db.query('SELECT * FROM company WHERE id=1')).rows[0];
 const items=(await db.query('SELECT DISTINCT i.* FROM items i JOIN movements m ON i.id=m.item_id WHERE m.customer_id=$1 ORDER BY i.name',[d.customer_id])).rows;
 const lines: Record<string,unknown>[] = [], damages: Record<string,unknown>[] = [];
 for(const item of items) {
   const ms=(await db.query('SELECT * FROM movements WHERE customer_id=$1 AND item_id=$2 AND ($3::text IS NULL OR site_name=$3) ORDER BY date,created_at,id',[d.customer_id,item.id,d.site_name??null])).rows.map(m=>({...m,created_at:m.created_at.toISOString()}));
   const rates=(await db.query('SELECT * FROM rates WHERE item_id=$1 ORDER BY effective_from',[item.id])).rows;
   for(const s of rentalSegments(ms,d.period_start,d.period_end,rates)) lines.push({...s,item_id:item.id,name:item.name,hsn:item.hsn});
   for(const m of ms) if(m.date>=d.period_start && m.date<=d.period_end && m.damaged_quantity>0) damages.push({movement_id:m.id,item_id:item.id,name:item.name,date:m.date,quantity:m.damaged_quantity,price:m.damage_price,amount:damageAmount(m.damaged_quantity,m.damage_price)});
 }
 if(!lines.length&&!damages.length) throw new Error('There are no billable items or damage charges in this period.');
 const result={...d,billing_scope:d.site_name===undefined?'company':'site',company,customer,lines,damages,...totals(lines.map(l=>String(l.amount)),damages.map(l=>String(l.amount)),String(d.gst_percent))};
 if(d.discount_amount!==undefined||d.expense_amount!==undefined)Object.assign(result,discountedTotals(new Decimal(result.subtotal).add(d.expense_amount||0).toFixed(2),d.gst_percent,d.discount_amount||0));
 const tax=invoiceTax(result);return {...roundInvoice(result),tax,document_details:{...d.document_details,tax_mode:tax.tax_mode}};
}
const invoiceNumberInput=z.object({invoice_no:z.string().trim().max(80).regex(/^[A-Za-z0-9/-]*$/,'Use letters, numbers, / or - for the invoice number.').optional()});
async function availableInvoiceNumber(db:PoolClient,requested:string|undefined,current?:{id:string;invoice_no:string},onDate=today()){
 const manual=requested||current?.invoice_no;
 if(manual){
  const duplicate=await db.query('SELECT id FROM invoices WHERE lower(invoice_no)=lower($1) AND ($2::uuid IS NULL OR id<>$2) LIMIT 1',[manual,current?.id||null]);
  if(duplicate.rowCount)throw new Error('This invoice number is already used. Enter a different invoice number.');
  return manual;
 }
 const year=Number(onDate.slice(0,4))-(Number(onDate.slice(5,7))<4?1:0);
 // A manually entered number may already occupy the next automatic number.
 for(;;){const n=(await db.query("SELECT nextval('invoice_number') AS n")).rows[0].n;const number=`JE/${String(year).slice(2)}-${String(year+1).slice(2)}/${n}`;if(!(await db.query('SELECT 1 FROM invoices WHERE lower(invoice_no)=lower($1)',[number])).rowCount)return number;}
}
export async function createInvoice(input:unknown,preview=false) {
 const requested=invoiceNumberInput.parse(input).invoice_no;
 return transaction(async db=> {
   await db.query('SELECT pg_advisory_xact_lock(914712)');
   const s=await calculateInvoice(db,{...(input as Record<string,unknown>),invoice_date:(input as Record<string,unknown>).invoice_date??today()});
   const overlap=await db.query(`SELECT invoice_no FROM invoices WHERE customer_id=$1 AND status='FINAL' AND period_start <= $3 AND period_end >= $2 AND ($4='company' OR snapshot->>'billing_scope'='company' OR COALESCE(snapshot->>'site_name','')=$5)`,[s.customer_id,s.period_start,s.period_end,s.billing_scope,s.site_name||'']);
   if(overlap.rows.length) throw new Error(`This period overlaps finalized invoice ${overlap.rows[0].invoice_no}.`);
   if(preview) return s;
   const number=await availableInvoiceNumber(db,requested,undefined,s.invoice_date),id=randomUUID();
   await db.query(`INSERT INTO invoices(id,invoice_no,customer_id,period_start,period_end,gst_percent,snapshot,rental_total,damage_total,subtotal,gst_amount,grand_total,notes,invoice_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[id,number,s.customer_id,s.period_start,s.period_end,s.gst_percent,JSON.stringify(s),s.rental_total,s.damage_total,s.subtotal,s.gst_amount,s.grand_total,s.notes,s.invoice_date]);
   await audit(db,'INVOICE_DRAFT',id,{...s,invoice_no:number}); return {id,invoice_no:number};
 });
}
export async function finalizeInvoice(id:string,user:User) {
 uuid.parse(id);
 return transaction(async db=> {
   await db.query('SELECT pg_advisory_xact_lock(914715)');
   await db.query('SELECT pg_advisory_xact_lock(914712)');
   const invoice=(await db.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE',[id])).rows[0];
   if(!invoice) throw new Error('Invoice not found.');
   if(invoice.status==='DELETED')throw new Error('Deleted invoices cannot be finalized.');
   if(invoice.status==='FINAL') {await postInvoice(db,user,invoice);return {id};}
   const overlap=(await db.query(`SELECT invoice_no FROM invoices WHERE customer_id=$1 AND status='FINAL' AND period_start<=$3 AND period_end>=$2 AND ($4='company' OR snapshot->>'billing_scope'='company' OR COALESCE(snapshot->>'site_name','')=$5)`,[invoice.customer_id,invoice.period_start,invoice.period_end,invoice.snapshot.billing_scope||'company',invoice.snapshot.site_name||''])).rows;
   if(overlap.length) throw new Error(`Period overlaps ${overlap[0].invoice_no}.`);
   const fresh=await calculateInvoice(db,{...invoice,invoice_date:invoice.invoice_date??invoice.snapshot.invoice_date,expense_amount:invoice.snapshot.expense_amount,expense_reason:invoice.snapshot.expense_reason,discount_amount:invoice.snapshot.discount_amount,site_name:invoice.snapshot.site_name,document_details:invoice.snapshot.document_details});
   if(!invoice.snapshot.invoice_date)delete fresh.invoice_date;
   if(!invoice.snapshot.billing_scope)delete (fresh as any).billing_scope;
   const saved=roundInvoice({...invoice.snapshot,company:{...invoice.snapshot.company,invoice_declaration:fresh.company.invoice_declaration,...(fresh.company.use_default_branding!==undefined?{use_default_branding:fresh.company.use_default_branding}:{})}});
   if(JSON.stringify(fresh)!==JSON.stringify(saved)) {
     // JSONB key order is not stable: compare canonicalized snapshots.
     const stable=(v:unknown):string=>JSON.stringify(v,(_k,val)=>val&&typeof val==='object'&&!Array.isArray(val)?Object.fromEntries(Object.entries(val).sort(([a],[b])=>a.localeCompare(b))):val);
     if(stable(fresh)!==stable(saved)) throw new Error('Source data changed since this draft was saved. Generate and review a fresh draft before finalizing.');
   }
   const finalized=(await db.query("UPDATE invoices SET status='FINAL',finalized_at=now(),snapshot=$2,grand_total=$3 WHERE id=$1 RETURNING *",[id,JSON.stringify(saved),saved.grand_total])).rows[0];
   await postInvoice(db,user,finalized);
   await audit(db,'INVOICE_FINALIZE',id,{});return {id};
 });
}
export async function updateInvoice(id:string,input:unknown) {
 uuid.parse(id);
 const requested=invoiceNumberInput.parse(input).invoice_no;
 return transaction(async db=>{
   await db.query('SELECT pg_advisory_xact_lock(914712)');
   const old=(await db.query('SELECT id,status,invoice_no,invoice_date FROM invoices WHERE id=$1 FOR UPDATE',[id])).rows[0];
   if(!old) throw new Error('Invoice not found.');
   if(old.status!=='DRAFT') throw new Error('Final invoices are locked. Use a credit/debit note.');
   const s=await calculateInvoice(db,{...(input as Record<string,unknown>),invoice_date:(input as Record<string,unknown>).invoice_date??old.invoice_date??today()});
   const overlap=(await db.query(`SELECT invoice_no FROM invoices WHERE customer_id=$1 AND status='FINAL' AND period_start<=$3 AND period_end>=$2 AND ($4='company' OR snapshot->>'billing_scope'='company' OR COALESCE(snapshot->>'site_name','')=$5)`,[s.customer_id,s.period_start,s.period_end,s.billing_scope,s.site_name||''])).rows;
   if(overlap.length) throw new Error(`Period overlaps finalized invoice ${overlap[0].invoice_no}.`);
   const number=await availableInvoiceNumber(db,requested,old);
   await db.query(`UPDATE invoices SET invoice_no=$13,customer_id=$2,period_start=$3,period_end=$4,gst_percent=$5,snapshot=$6,rental_total=$7,damage_total=$8,subtotal=$9,gst_amount=$10,grand_total=$11,notes=$12,invoice_date=$14 WHERE id=$1`,[id,s.customer_id,s.period_start,s.period_end,s.gst_percent,JSON.stringify(s),s.rental_total,s.damage_total,s.subtotal,s.gst_amount,s.grand_total,s.notes,number,s.invoice_date]);
   await audit(db,'INVOICE_DRAFT_UPDATE',id,{...s,invoice_no:number,previous_invoice_no:old.invoice_no});return {id};
 });
}
export async function saveCompany(input:unknown) {
 const d=z.object({name:text.min(1),unit1:text,unit2:text,mobile:text,email:text,website:text,gst_no:text,bank_name:text,bank_account:text,bank_ifsc:text,logo:z.string().max(700000).refine(v=>!v||/^data:image\/(png|jpeg|webp);base64,/.test(v),'Upload a PNG, JPEG or WebP logo'),gst_percent:z.coerce.number().min(0).max(100),terms:text,invoice_declaration:text.optional()}).parse(input);
 return transaction(async db=>{ await db.query(`UPDATE company SET name=$1,unit1=$2,unit2=$3,mobile=$4,email=$5,website=$6,gst_no=$7,bank_name=$8,bank_account=$9,bank_ifsc=$10,logo=$11,gst_percent=$12,terms=$13,invoice_declaration=COALESCE($14,invoice_declaration) WHERE id=1`,[d.name,d.unit1,d.unit2,d.mobile,d.email,d.website,d.gst_no,d.bank_name,d.bank_account,d.bank_ifsc,d.logo,d.gst_percent,d.terms,d.invoice_declaration??null]);await db.query('UPDATE public.erp_companies SET name=$1 WHERE schema_name=current_schema()',[d.name]);await audit(db,'COMPANY_SAVE','1',d);return {ok:true}; });
}
export async function saveQuotation(input:unknown) {
 const d=z.object({id:uuid.optional(),customer_id:uuid,date,deposit:amount,terms:text,pdc_terms:text.default(''),reference:z.string().trim().max(80).default(''),gst_percent:z.coerce.number().min(0).max(100).optional(),dispatch_days:z.coerce.number().int().min(0).max(365).default(7),required_documents:text.default(''),lines:z.array(z.object({item_id:uuid,quantity:z.coerce.number().int().positive(),rate:amount})).min(1)}).parse(input);
 return transaction(async db=> {
   const customer=(await db.query('SELECT * FROM customers WHERE id=$1',[d.customer_id])).rows[0];
   if(!customer) throw new Error('Customer not found.');
   const company=(await db.query('SELECT * FROM company WHERE id=1')).rows[0];
   const lines=[];
   for(const l of d.lines) {const i=(await db.query('SELECT * FROM items WHERE id=$1',[l.item_id])).rows[0];if(!i) throw new Error('Item not found.');lines.push({...l,name:i.name,weight:i.weight,weight_total:money(new Decimal(i.weight||0).mul(l.quantity)),daily_total:damageAmount(l.quantity,String(l.rate)),material_value:i.material_value,material_total:damageAmount(l.quantity,i.material_value),monthly_total:damageAmount(l.quantity*30,String(l.rate))});}
   const id=d.id||randomUUID(),snapshot={...d,gst_percent:d.gst_percent??Number(company.gst_percent||0),customer,company,lines,material_total:money(lines.reduce((s,l)=>s+Number(l.material_total),0)),monthly_total:money(lines.reduce((s,l)=>s+Number(l.monthly_total),0))};
   if(d.id&&!(await db.query('SELECT id FROM quotations WHERE id=$1 FOR UPDATE',[d.id])).rowCount)throw new Error('Quotation not found.');
   await db.query('INSERT INTO quotations(id,customer_id,date,snapshot) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET customer_id=$2,date=$3,snapshot=$4',[id,d.customer_id,d.date,JSON.stringify(snapshot)]);return {id};
 });
}

export async function saveSite(user:User,input:unknown){
 const d=z.object({customer_id:uuid,action:z.enum(['create','edit','delete']),name:text.min(1).max(200),new_name:text.min(1).max(200).optional()}).parse(input);demand(user,'sites',d.action);
 return transaction(async db=>{
 await db.query('SELECT pg_advisory_xact_lock(914715)');
 const c=(await db.query('SELECT * FROM customers WHERE id=$1 FOR UPDATE',[d.customer_id])).rows[0];if(!c)throw new Error('Customer not found.');
 const old:string[]=c.sites||[];if(d.action!=='create'&&!old.includes(d.name))throw new Error('Site no longer exists. Refresh the page.');
 if(d.action!=='create'&&(await db.query('SELECT 1 FROM movements WHERE customer_id=$1 AND site_name=$2 LIMIT 1',[c.id,d.name])).rowCount)throw new Error('Sites used by challans cannot be renamed or deleted.');
 if(d.action==='edit'&&!d.new_name)throw new Error('Enter the new site name.');
 const sites=siteList.parse(d.action==='create'?[...old,d.name]:d.action==='delete'?old.filter(n=>n!==d.name):old.map(n=>n===d.name?d.new_name!:n));
 await db.query('UPDATE customers SET sites=$2 WHERE id=$1',[c.id,JSON.stringify(sites)]);await audit(db,'SITE_'+d.action.toUpperCase(),c.id,{before:old,after:sites,user_id:user.id});return {ok:true};
 });
}
