import Decimal from 'decimal.js';

// Round only the invoice payable, after GST. Rental and tax values retain paise.
export function roundInvoice<T extends {subtotal:string|number;gst_amount:string|number}>(snapshot:T){
 const before=new Decimal(snapshot.subtotal).add(snapshot.gst_amount);
 const rounded=before.toDecimalPlaces(0,Decimal.ROUND_HALF_UP);
 return {...snapshot,round_off:rounded.sub(before).toFixed(2),grand_total:rounded.toFixed(2)};
}
export function roundDraft<T extends Record<string,any>>(record:T){
 if(record.status!=='DRAFT')return record;
 const snapshot=roundInvoice(record.snapshot);
 return {...record,snapshot,grand_total:snapshot.grand_total};
}
