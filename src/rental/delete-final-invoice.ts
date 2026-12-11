import {invoiceDate as postingDate} from './invoice-date';
import type pg from 'pg';
import {randomUUID} from 'node:crypto';
import {AccessError,type User} from '@/shared/access';
import {paymentRowsSql} from './payments';

// Called under the same accounting and rental transaction locks used by posting.
export async function deleteFinalInvoice(db:pg.PoolClient,user:User,invoice:any,reason:string){
 if(invoice.status==='DELETED')return {deleted:true,repeated:true};
 if((await db.query('SELECT 1 FROM ('+paymentRowsSql+') p WHERE invoice_id=$1',[invoice.id])).rowCount)
  throw new AccessError('This invoice has allocated payments. Reverse or correct those receipts before deleting it.',409);
 const settings=(await db.query('SELECT * FROM rental_acc_accounting_settings WHERE id=1')).rows[0];
 const date=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
 const original=(await db.query('SELECT * FROM rental_acc_vouchers WHERE source_invoice_id=$1',[invoice.id])).rows[0];
 const invoiceDate=postingDate(invoice);
 if(settings.closed_through&&invoiceDate<=settings.closed_through || date<settings.financial_year_start || settings.closed_through&&date<=settings.closed_through)
  throw new AccessError('This invoice belongs to a closed accounting period. It cannot be deleted.',409);
 if((await db.query("SELECT 1 FROM rental_acc_vouchers v WHERE type='Sales' AND reference=$1 AND source_invoice_id IS NULL AND NOT EXISTS(SELECT 1 FROM rental_acc_vouchers r WHERE r.reverses_id=v.id)",[invoice.invoice_no])).rowCount)
  throw new AccessError('A manual sales voucher uses this invoice number. Review and reverse it first.',409);
 let reversal:string|null=null;
 if(original){
  if((await db.query('SELECT 1 FROM rental_acc_vouchers WHERE reverses_id=$1',[original.id])).rowCount)throw new AccessError('The invoice posting was already reversed. Review its history before deleting.',409);
  reversal=randomUUID();
  const n=(await db.query("SELECT nextval('rental_acc_voucher_number') n")).rows[0].n;
  const lines=original.lines.map((l:any)=>({...l,debit:l.credit,credit:l.debit}));
  const details={deleted_invoice_id:invoice.id,reason};
  await db.query(`INSERT INTO rental_acc_vouchers(id,voucher_no,type,date,narration,reference,lines,total,reverses_id,details,request_snapshot,created_by)
   VALUES($1,$2,'Journal',$3,$4,$5,$6,$7,$8,$9,$9,$10)`,[reversal,'RV/'+date.slice(0,4)+'/'+String(n).padStart(6,'0'),date,'Deletion of '+invoice.invoice_no+': '+reason,invoice.invoice_no,JSON.stringify(lines),original.total,original.id,JSON.stringify(details),user.id]);
 }
 await db.query("UPDATE invoices SET status='DELETED',deleted_at=now(),deleted_by=$2,deletion_reason=$3 WHERE id=$1",[invoice.id,user.id,reason]);
 await db.query("INSERT INTO erp_audit(user_id,action,entity_id,details) VALUES($1,'RENTAL_INVOICE_DELETED',$2,$3)",[user.id,invoice.id,JSON.stringify({reason,record:invoice,reversal_id:reversal})]);
 return {deleted:true,reversal_id:reversal};
}
