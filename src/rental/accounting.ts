import {invoiceDate as postingDate} from './invoice-date';
import {paymentRowsSql,withPayments} from './payments';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import Decimal from 'decimal.js';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {readSnapshot,transaction} from '@/lib/db';
import {AccessError,demand,type User} from '@/shared/access';
const mfgToday=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
const cash=(v:any)=>new Decimal(v).toFixed(2);
export const ledgerGroups=['Bank Accounts','Cash-in-Hand','Sundry Debtors','Sundry Creditors','Sales Accounts','Purchase Accounts','Direct Expenses','Indirect Expenses','Duties & Taxes','Capital Account','Current Assets','Current Liabilities'] as const;
const id=z.string().uuid(),text=z.string().trim().max(2000),date=z.string().refine(s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s,'Invalid date.');
const money=z.coerce.number().min(0).max(99999999999).refine(v=>new Decimal(v).decimalPlaces()<=2,'Amounts allow at most 2 decimal places.');
const party=z.object({mailing_name:text.default(''),address:text.default(''),state:text.default(''),country:text.default('India'),gst_registration:z.enum(['Unknown','Regular','Composition','Unregistered/Consumer']).default('Unknown'),gstin:z.string().trim().toUpperCase().refine(s=>s===''||/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(s),'Enter a valid 15-character GSTIN.').default(''),place_of_supply:text.default('')});
const details=z.object({allocations:z.array(z.object({invoice_id:id,amount:money.refine(v=>v>0,'Allocation must be positive.')})).max(100).optional(),receipt_invoice_id:z.union([id,z.literal('')]).default(''),delivery_note:text.default(''),dispatch_document:text.default(''),dispatched_through:text.default(''),destination:text.default(''),carrier:text.default(''),lr_number:text.default(''),lr_date:z.union([date,z.literal('')]).default(''),vehicle_no:text.default(''),buyer:party.optional()}).default({receipt_invoice_id:'',delivery_note:'',dispatch_document:'',dispatched_through:'',destination:'',carrier:'',lr_number:'',lr_date:'',vehicle_no:''});
async function audit(db:any,user:User,action:string,key:string,value:unknown){await db.query('INSERT INTO erp_audit(user_id,action,entity_id,details) VALUES($1,$2,$3,$4)',[user.id,action,key,JSON.stringify(value)]);}
export async function saveLedger(user:User,input:unknown){const d=z.object({id:id.optional(),name:text.min(1).max(150),group_name:z.enum(ledgerGroups),customer_id:z.union([id,z.literal('')]).optional(),supplier_id:z.union([id,z.literal('')]).optional(),party_details:party,is_active:z.boolean().default(true)}).parse(input);
 if(d.customer_id||d.group_name==='Sundry Debtors')throw new AccessError('Customer ledgers are maintained automatically. Edit the customer profile in Customers.');

 if(d.supplier_id)throw new AccessError('Customer ledgers belong under Sundry Debtors; supplier ledgers under Sundry Creditors.');
 return transaction(async db=>{await db.query('SELECT pg_advisory_xact_lock(914715)');const key=d.id||randomUUID();if(d.id){const old=(await db.query('SELECT * FROM rental_acc_ledgers WHERE id=$1',[key])).rows[0];if(!old)throw new AccessError('Ledger not found.',404);if(old.customer_id)throw new AccessError('Edit the linked customer profile instead.');if((await db.query('SELECT 1 FROM rental_acc_vouchers WHERE lines @> $1::jsonb LIMIT 1',[JSON.stringify([{ledger_id:key}])])).rowCount&&(old.group_name!==d.group_name||(old.customer_id||'')!==(d.customer_id||'')||(old.supplier_id||'')!==(d.supplier_id||'')))throw new AccessError('A used ledger’s group and party link are locked.');}
 await db.query('INSERT INTO rental_acc_ledgers(id,name,group_name,customer_id,supplier_id,party_details,is_active,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO UPDATE SET name=$2,group_name=$3,customer_id=$4,supplier_id=$5,party_details=$6,is_active=$7',[key,d.name,d.group_name,d.customer_id||null,d.supplier_id||null,JSON.stringify(d.party_details),d.is_active,user.id]);await audit(db,user,'RENTAL_LEDGER_SAVE',key,d);return {id:key};});
}
const voucherSchema=z.object({id,type:z.enum(['Payment','Receipt','Contra','Journal','Purchase','Sales']),date,narration:text.min(3),reference:text.default(''),lines:z.array(z.object({ledger_id:id,debit:money,credit:money})).min(2).max(100),source_invoice_id:id.optional(),reverses_id:id.optional(),details});
export async function postVoucher(user:User,input:unknown,client?:PoolClient){
 const raw=input as Record<string,unknown>;
 let normalized=input;
 if(raw?.entry_mode==='simple'){
 const simple=z.object({type:z.enum(['Payment','Receipt']),party_ledger_id:id,bank_ledger_id:id,amount:money.refine(v=>v>0,'Enter a positive amount.')}).parse(raw);
 if(simple.party_ledger_id===simple.bank_ledger_id)throw new AccessError('Choose different party and bank accounts.');
 const receipt=simple.type==='Receipt';
 normalized={...raw,lines:[{ledger_id:simple.party_ledger_id,debit:receipt?0:simple.amount,credit:receipt?simple.amount:0},{ledger_id:simple.bank_ledger_id,debit:receipt?simple.amount:0,credit:receipt?0:simple.amount}]};
 }
 const d=voucherSchema.parse(normalized);if(d.date>mfgToday())throw new AccessError('Future vouchers cannot be posted.');
 if(d.reverses_id)demand(user,'accounts','delete');
 if(new Set(d.lines.map(l=>l.ledger_id)).size!==d.lines.length)throw new AccessError('Use one line per ledger.');
 const debit=d.lines.reduce((s,l)=>s.add(l.debit),new Decimal(0)),credit=d.lines.reduce((s,l)=>s.add(l.credit),new Decimal(0));
 if(debit.lte(0)||!debit.eq(credit)||d.lines.some(l=>(l.debit>0)===(l.credit>0)))throw new AccessError('Each line must have either debit or credit, and total debits must equal total credits.');
 const run=async(db:PoolClient)=>{await db.query('SELECT pg_advisory_xact_lock(914715)');const existing=(await db.query('SELECT * FROM rental_acc_vouchers WHERE id=$1',[d.id])).rows[0];if(existing){if(!isDeepStrictEqual(existing.request_snapshot,d))throw new AccessError('Submission ID already used for a different voucher.',409);return {id:d.id,repeated:true};}
 const settings=(await db.query('SELECT * FROM rental_acc_accounting_settings WHERE id=1')).rows[0];if(!settings?.company_name)throw new AccessError('Set the accounting company and opening date first.');if(d.date<settings.financial_year_start||settings.closed_through&&d.date<=settings.closed_through)throw new AccessError('Voucher date is outside the open accounting period.');
 const activeLedgers = new Map((await db.query('SELECT * FROM rental_acc_ledgers WHERE id=ANY($1::uuid[]) AND is_active',[d.lines.map(l=>l.ledger_id)])).rows.map(l=>[l.id,l]));
 const lines:Record<string,any>[]=[];for(const l of d.lines){const ledger=activeLedgers.get(l.ledger_id);if(!ledger)throw new AccessError('Choose active ledgers.');lines.push({...l,debit:cash(l.debit),credit:cash(l.credit),name:ledger.customer_id?ledger.party_details.mailing_name:ledger.name,group_name:ledger.group_name,customer_id:ledger.customer_id,party_details:ledger.party_details});}
 const bank=(l:typeof lines[number])=>['Bank Accounts','Cash-in-Hand'].includes(l.group_name);
 if(raw?.entry_mode==='simple'){
 const partyLine=lines.find(l=>l.ledger_id===raw.party_ledger_id),bankLine=lines.find(l=>l.ledger_id===raw.bank_ledger_id);
 if(!partyLine||!bankLine||bank(partyLine)||!bank(bankLine))throw new AccessError('Select a party/expense ledger and a bank or cash account.');
 }

 if(d.type==='Payment'&&(!lines.some(l=>bank(l)&&Number(l.credit)>0)||lines.some(l=>bank(l)&&Number(l.debit)>0)))throw new AccessError('Payment must credit a cash/bank ledger. Use Contra for bank transfers.');
 if(d.type==='Receipt'&&(!lines.some(l=>bank(l)&&Number(l.debit)>0)||lines.some(l=>bank(l)&&Number(l.credit)>0)))throw new AccessError('Receipt must debit a cash/bank ledger. Use Contra for bank transfers.');
 if(d.type==='Contra'&&!lines.every(bank))throw new AccessError('Contra transfers use only bank and cash ledgers.');
 if(d.type==='Sales'&&!lines.some(l=>l.group_name==='Sales Accounts'&&Number(l.credit)>0))throw new AccessError('Sales must credit a sales ledger.');
 if(d.type==='Purchase'&&!lines.some(l=>l.group_name==='Purchase Accounts'&&Number(l.debit)>0))throw new AccessError('Purchase must debit a purchase ledger.');
 if(d.reverses_id){if((await db.query('SELECT 1 FROM rental_acc_vouchers WHERE reverses_id=$1',[d.reverses_id])).rowCount)throw new AccessError('This voucher has already been reversed.',409);const original=(await db.query('SELECT * FROM rental_acc_vouchers WHERE id=$1',[d.reverses_id])).rows[0];if(!original||original.reverses_id||d.type!=='Journal'||d.source_invoice_id||d.date<original.date)throw new AccessError('Invalid reversal. Use a journal dated on or after the original voucher.');if(original.source_invoice_id)throw new AccessError('This is a finalized invoice charge. It cannot be deleted independently of the invoice; use a documented credit adjustment.',409);if(original.lines.length!==lines.length||!original.lines.every((o:any)=>lines.some(l=>l.ledger_id===o.ledger_id&&new Decimal(l.debit).eq(o.credit)&&new Decimal(l.credit).eq(o.debit))))throw new AccessError('A reversal must exactly reverse every original line.');}
 if(d.source_invoice_id){
  const invoice=(await db.query(`SELECT customer_id, invoice_date, finalized_at, generated_at, grand_total, subtotal, gst_amount FROM invoices WHERE id=$1 AND status='FINAL'`,[d.source_invoice_id])).rows[0];
  if(!invoice||d.type!=='Sales'||d.reverses_id||d.date!==postingDate(invoice))throw new AccessError('Linked sales voucher must use the final invoice date and exact total.');
  const customers=lines.filter(l=>l.group_name==='Sundry Debtors');
  if(Number(invoice.grand_total)>0?(customers.length!==1||customers[0].customer_id!==invoice.customer_id||!new Decimal(customers[0].debit).eq(invoice.grand_total)||Number(customers[0].credit)!==0):customers.length!==0)throw new AccessError('Debit the ledger linked to this invoice’s customer for the exact payable.');
  const sum=(group:string)=>lines.filter(l=>l.group_name===group).reduce((s,l)=>s.add(l.credit).sub(l.debit),new Decimal(0));
  const rounding=lines.filter(l=>l.name==='Rental invoice round off'&&l.group_name==='Indirect Expenses'&&!l.customer_id);
  const expected=new Decimal(invoice.grand_total).sub(invoice.subtotal).sub(invoice.gst_amount);
  if(!sum('Sales Accounts').eq(invoice.subtotal)||!sum('Duties & Taxes').eq(invoice.gst_amount)||!rounding.reduce((s,l)=>s.add(l.credit).sub(l.debit),new Decimal(0)).eq(expected)||lines.some(l=>!['Sales Accounts','Duties & Taxes','Sundry Debtors'].includes(l.group_name)&&!rounding.includes(l)))throw new AccessError('Sales, tax and round-off entries must match the invoice exactly.');
 }

 const allocations=d.details.allocations?.length?d.details.allocations:d.details.receipt_invoice_id?[{invoice_id:d.details.receipt_invoice_id,amount:Number(debit)}]:[];
 if(d.details.allocations?.length&&d.details.receipt_invoice_id)throw new AccessError('Choose split allocations or a single invoice, not both.');
 if(new Set(allocations.map(a=>a.invoice_id)).size!==allocations.length)throw new AccessError('Allocate each invoice only once.');
 if(allocations.reduce((s,a)=>s.add(a.amount),new Decimal(0)).gt(debit))throw new AccessError('Invoice allocations exceed the receipt amount.');
 const ids=allocations.map(a=>a.invoice_id);
 const targets=new Map(ids.length?(await db.query(`SELECT id, invoice_date, finalized_at, generated_at, customer_id, grand_total
   FROM invoices WHERE id=ANY($1::uuid[]) AND status='FINAL' ORDER BY id FOR UPDATE`,[ids])).rows.map(i=>[i.id,i]):[]);
 const receipts=new Map(ids.length?(await db.query(`SELECT invoice_id,sum(total) paid FROM (${paymentRowsSql}) p
   WHERE invoice_id=ANY($1::uuid[]) GROUP BY invoice_id`,[ids])).rows.map(p=>[p.invoice_id,p.paid]):[]);
 for(const allocation of allocations){
 const inv=targets.get(allocation.invoice_id);
 if(!inv||d.type!=='Receipt'||d.reverses_id||d.date<postingDate(inv))throw new AccessError('Choose a final invoice and a receipt date on or after its finalization.');
 const credits=lines.filter(l=>Number(l.credit)>0);
 if(credits.length!==1||credits[0].customer_id!==inv.customer_id||!lines.filter(l=>Number(l.debit)>0).every(bank))throw new AccessError('Credit this invoice customer and debit the receiving bank/cash account.');
 const paid=receipts.get(inv.id)??0;
 if(new Decimal(paid).add(allocation.amount).gt(inv.grand_total))throw new AccessError('Receipt exceeds this invoice remaining balance.');
 }
 const n=(await db.query("SELECT nextval('rental_acc_voucher_number') n")).rows[0].n,number=`RV/${d.date.slice(0,4)}/${String(n).padStart(6,'0')}`;
 await db.query('INSERT INTO rental_acc_vouchers(id,voucher_no,type,date,narration,reference,lines,total,source_invoice_id,reverses_id,details,request_snapshot,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[d.id,number,d.type,d.date,d.narration,d.reference,JSON.stringify(lines),debit.toFixed(2),d.source_invoice_id||null,d.reverses_id||null,JSON.stringify(d.details),JSON.stringify(d),user.id]);await audit(db,user,'RENTAL_VOUCHER_POSTED',d.id,{number,type:d.type,total:debit.toFixed(2)});return {id:d.id,number};};
 return client?run(client):transaction(run);
}
export async function saveAccountingSettings(user:User,input:unknown){demand(user,'settings','edit');const d=z.object({company_name:text.min(1),financial_year_start:date,closed_through:z.union([date,z.literal('')])}).parse(input);if(d.closed_through&&d.closed_through>mfgToday())throw new AccessError('Cannot close a future period.');return transaction(async db=>{await db.query('SELECT pg_advisory_xact_lock(914715)');const old=(await db.query('SELECT * FROM rental_acc_accounting_settings WHERE id=1')).rows[0];if(old.closed_through&&(!d.closed_through||d.closed_through<old.closed_through))throw new AccessError('A closed period cannot be reopened here.');if((await db.query('SELECT 1 FROM rental_acc_vouchers LIMIT 1')).rowCount&&(old.company_name!==d.company_name||old.financial_year_start!==d.financial_year_start))throw new AccessError('Company mapping and opening date are locked after the first voucher.');await db.query('UPDATE rental_acc_accounting_settings SET company_name=$1,financial_year_start=$2,closed_through=$3,updated_by=$4,updated_at=now() WHERE id=1',[d.company_name,d.financial_year_start,d.closed_through||null,user.id]);await audit(db,user,'RENTAL_ACCOUNTING_SETTINGS','1',d);return {ok:true};});}
export async function accountingState(){
 const {ledgers,vouchers,settings,invoices,customers,payments}=await readSnapshot({
   ledgers:'SELECT id,name,group_name,customer_id,party_details,supplier_id,is_active FROM rental_acc_ledgers ORDER BY name',
   vouchers:`SELECT id,voucher_no,type,date,narration,reference,lines,total,source_invoice_id,reverses_id,details,created_at
     FROM rental_acc_vouchers ORDER BY date DESC,created_at DESC`,
   settings:'SELECT company_name,financial_year_start,closed_through FROM rental_acc_accounting_settings WHERE id=1',
   invoices:`SELECT id,invoice_no,COALESCE(invoice_date,(finalized_at AT TIME ZONE 'Asia/Kolkata')::date) AS date,
     customer_id,subtotal,gst_amount,grand_total,snapshot->'customer' AS customer
     FROM invoices WHERE status='FINAL' ORDER BY finalized_at DESC`,
   customers:'SELECT id,name FROM customers ORDER BY name',
   payments:paymentRowsSql
 });
 const names = new Map(customers.map(c=>[c.id,c.name]));
 // Receipts need the original party identity, never the full PDF snapshot (logo, bank, line items).
 const bills=invoices.map(({customer,...i})=>({...i,snapshot:{customer:{
   name:customer?.name,address:customer?.address,gst_no:customer?.gst_no
 }}}));
 return {
   ledgers:ledgers.map(l=>({...l,name:l.customer_id?[names.get(l.customer_id),l.party_details.mailing_name].filter((n,i,a)=>n&&a.findIndex(v=>v?.toLowerCase()===n.toLowerCase())===i).join(' — ')||l.name:l.name})),
   vouchers,settings:settings[0],invoices:withPayments(bills,payments),customers,suppliers:[],today:mfgToday()
 };
}
