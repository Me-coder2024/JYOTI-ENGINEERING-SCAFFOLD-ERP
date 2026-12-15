import {withCompanyRoute} from '@/shared/company-route';
import {roundDraft} from '@/rental/invoice-rounding';
import {authorizeRequest} from '@/shared/request-access';
import {withInvoiceCompany} from '@/rental/invoice-company';
import {requireApi,errorResponse,sameOrigin} from '@/shared/guards';
import {paymentRowsSql,paymentSummary} from '@/rental/payments';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import * as service from '@/lib/service';
import { pool } from '@/lib/db';
export const runtime='nodejs';
export const dynamic='force-dynamic';
function timedJson(value:unknown,operation:string,start:number){
 const duration=Math.round(performance.now()-start);
 if(duration>1000)console.info(JSON.stringify({event:'slow_rental_request',operation,duration_ms:duration}));
 return NextResponse.json(value,{headers:{'Cache-Control':'private, no-store','Server-Timing':`application;dur=${duration}`}});
}
// Exports use the complete original snapshot on the server. The editor only needs
// the party name and state references for the legacy tax breakdown.
function screenInvoice(snapshot:Record<string,any>){
 const {company,customer,...invoice}=snapshot;
 return {...invoice,company:{state_code:company?.state_code||company?.gst_no?.slice(0,2)},
  customer:{name:customer?.name,state_code:customer?.state_code||customer?.gst_no?.slice(0,2),place_of_supply:customer?.place_of_supply}};
}
async function handleGET(req:NextRequest,{params}:{params:Promise<{path:string[]}>}) {
 try {
  const user=await requireApi(req,'rental');
  const path=(await params).path;
  authorizeRequest(user,req.nextUrl.pathname,'GET');
  if(path[0]==='state'){const start=performance.now();return timedJson(await service.workspaceState(user,req.nextUrl.searchParams.get('section')),'state',start);}
  if(path[0]==='invoices' && path[1]) {
   const id=z.string().uuid().parse(path[1]);
   const file=path[2]==='pdf'||path[2]==='xlsx';
   // Discard presentation-only fields in PostgreSQL before returning JSON to the app server.
   const projection=file?'i.*':`i.id,i.customer_id,i.invoice_no,i.status,i.invoice_date,i.generated_at,i.finalized_at,
      i.period_start,i.period_end,i.notes,i.gst_percent,i.rental_total,i.damage_total,i.subtotal,i.gst_amount,i.grand_total,
      i.snapshot #- '{company,logo}' AS snapshot`;
   const row=(await pool.query(`SELECT ${projection},${file?'(SELECT to_jsonb(c) FROM company c WHERE c.id=1)': 'NULL'} AS current_company,
     (SELECT json_agg(json_build_object('voucher_id',p.voucher_id,'voucher_no',p.voucher_no,'date',p.date,'total',p.total::text)
       ORDER BY p.date,p.voucher_no) FROM (${paymentRowsSql}) p WHERE p.invoice_id=i.id) AS receipts
     FROM invoices i WHERE i.id=$1 AND i.status<>'DELETED'`,[id])).rows[0];
   if(!row)return NextResponse.json({error:'Invoice not found.'},{status:404});
   const {current_company,receipts,...record}=row;
   const rounded=roundDraft(record);
   const invoice=file?withInvoiceCompany(rounded,current_company||{}):{...rounded,snapshot:screenInvoice(rounded.snapshot)};
   invoice.payments=receipts||[];
   Object.assign(invoice,paymentSummary(invoice.grand_total,invoice.payments));
   if(path[2]==='pdf') return new Response(new Uint8Array(await (await import('@/lib/documents')).makePdf(invoice)),{headers:{'Content-Type':'application/pdf','Content-Disposition':`${req.nextUrl.searchParams.get('preview')==='1'?'inline':'attachment'}; filename="${invoice.invoice_no.replaceAll('/','-')}.pdf"`,'Cache-Control':'private, no-store'}});
   if(path[2]==='xlsx')return new Response(await (await import('@/rental/invoice-reference')).invoiceExcel(invoice),{headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="${invoice.invoice_no.replaceAll('/','-')}.xlsx"`,'Cache-Control':'private, no-store'}});
   return NextResponse.json(invoice);
  }
  if(path[0]==='quotations'&&path[1]) {
    const quote=(await pool.query('SELECT * FROM quotations WHERE id=$1',[z.string().uuid().parse(path[1])])).rows[0];
    if(!quote) return NextResponse.json({error:'Quotation not found.'},{status:404});
    return new Response(new Uint8Array(await (await import('@/lib/documents')).makePdf(quote,true)),{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="quotation.pdf"'}});
  }
  if(path[0]==='export') {
   const result=path[1]==='ledger'?(await (await import('@/rental/material-export')).materialExport(new URLSearchParams({customer:req.nextUrl.searchParams.get('customer')||'',start:req.nextUrl.searchParams.get('start')||'1900-01-01',end:req.nextUrl.searchParams.get('end')||new Date().toISOString().slice(0,10),format:'xlsx'}))).bytes:await (await import('@/lib/documents')).makeExcel(path[1]);
   return new Response(new Uint8Array(result),{headers:{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="jyoti-${path[1]}.xlsx"`}});
  }
  return NextResponse.json({error:'Not found.'},{status:404});
 } catch(error) {return errorResponse(error);}
}
async function handlePOST(req:NextRequest,{params}:{params:Promise<{path:string[]}>}) {
 try {
  sameOrigin(req);
  const path=(await params).path;
  const user=await requireApi(req,'rental');
  const start=performance.now();
  const data=await req.json();
  authorizeRequest(user,req.nextUrl.pathname,'POST',data);
  let result;
  if(path[0]==='sites') result=await service.saveSite(user,data);
  else if(path[0]==='customers') result=await service.saveCustomer(data);
  else if(path[0]==='items') result=await service.saveItem(data);
  else if(path[0]==='movements') result=await service.saveMovement(data,path[1]==='preview',user);
  else if(path[0]==='invoices'&&path[2]==='finalize') result=await service.finalizeInvoice(path[1],user);
  else if(path[0]==='invoices'&&path[1]&&path[1]!=='preview') result=await service.updateInvoice(path[1],data);
  else if(path[0]==='invoices') result=await service.createInvoice(data,path[1]==='preview');
  else if(path[0]==='company') result=await service.saveCompany(data);
  else if(path[0]==='quotations') result=await service.saveQuotation(data);
  else return NextResponse.json({error:'Not found.'},{status:404});
  if(path[0]==='invoices'&&path[1]==='preview')result=screenInvoice(result);
  return timedJson(result,path.slice(0,1).join('/')+(path[1]==='preview'?'/preview':''),start);
 } catch(error) {return errorResponse(error);}
}

export const GET=withCompanyRoute(handleGET);

export const POST=withCompanyRoute(handlePOST);
