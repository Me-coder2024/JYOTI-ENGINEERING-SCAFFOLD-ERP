export function invoiceDate(invoice:Record<string,any>):string{
 if(invoice.invoice_date)return String(invoice.invoice_date).slice(0,10);
 const original=invoice.finalized_at||invoice.generated_at;
 return new Date(original).toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
}
