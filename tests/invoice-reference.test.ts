import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {PDFDocument} from 'pdf-lib';
import {invoiceExcel,referenceInvoicePdf} from '../src/rental/invoice-reference';
const row={name:'Scaffolding pipe',hsn:'995457',start:'2026-09-01',end:'2026-09-30',days:30,quantity:100,rate:'1.2345',amount:'3703.50'};
const invoice={invoice_no:'TEST-1',status:'DRAFT',generated_at:'2026-10-01',snapshot:{company:{name:'JYOTI ENGINEERING'},customer:{state_code:'24',name:'Example customer',address:'Sample address'},period_start:row.start,period_end:row.end,lines:[row],damages:[],rental_total:'3703.50',damage_total:'0',subtotal:'3703.50',gst_percent:18,gst_amount:'666.63',grand_total:'4370.13',document_details:{tax_mode:'CGST_SGST'}},payments:[{date:'2026-10-02',voucher_no:'RV-1',total:'1000'}]};
test('invoice Excel preserves rates, billing periods and allocated payments',async()=>{
 const b=new ExcelJS.Workbook();await b.xlsx.load(Buffer.from(await invoiceExcel(invoice)) as any);
 const rows=b.getWorksheet('Invoice')!.getSheetValues() as any[];
 const material=rows.find(r=>r?.[1]==='Scaffolding pipe');assert.equal(material[7],1.2345);assert.equal(material[5],30);assert.equal(material[9],3703.5);
 assert.equal(rows.find(r=>r?.[1]==='Net Amount')[9],4370);assert.ok(!rows.some(r=>r?.[1]==='Outstanding'));assert.equal(rows.find(r=>r?.[1]==='Round Off')[9],-0.13);
 assert.equal(b.getWorksheet('Payment history')!.getRow(2).getCell(2).value,'RV-1');
});
test('reference invoice generates A4 and paginates rental history without changing input',async()=>{
 const before=JSON.stringify(invoice);const pdf=await PDFDocument.load(await referenceInvoicePdf(invoice));assert.equal(pdf.getPageCount(),2);assert.equal(Math.round(pdf.getPage(0).getWidth()),595);assert.equal(JSON.stringify(invoice),before);
 const long=await PDFDocument.load(await referenceInvoicePdf({...invoice,snapshot:{...invoice.snapshot,lines:Array.from({length:80},()=>row)}}));assert.ok(long.getPageCount()>3);
});

async function pdfText(record:Record<string,any>){
 const {PDFRawStream,decodePDFRawStream}=await import('pdf-lib');const doc=await PDFDocument.load(await referenceInvoicePdf(record));let result='';
 for(const [,obj] of doc.context.enumerateIndirectObjects())if(obj instanceof PDFRawStream){try{const raw=Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1');for(const m of raw.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g))result+=Buffer.from(m[1],'hex').toString('latin1')+'\n';}catch{}}
 return result;
}
test('invoice preserves item columns and prints reference party and footer sections',async()=>{
 const text=await pdfText({...invoice,snapshot:{...invoice.snapshot,document_details:{ship_to:'Separate delivery address',reference:'PO-42',other_references:'Other-43'},company:{...invoice.snapshot.company,terms:'Saved declaration',bank_name:'Saved bank'}}});
 for(const label of ['JYOTI ENGINEERING','Consignee (Ship to)','Buyer (Bill to)','Separate delivery address','Sample address','Invoice No.','Mode/Terms of Payment','PO-42','Other-43','Dispatch Doc No.','Terms of Delivery','From Date','To Date','Scaffolding pipe','Taxable Value','Tax Amount (in words)',"Company's Bank Details",'Saved bank','Saved declaration','Authorised Signatory','This is a Computer Generated Invoice'])assert.ok(text.includes(label),label);
 assert.doesNotMatch(text,/INR INR/);assert.doesNotMatch(text,/IGST/);
 const interstate=await pdfText({...invoice,snapshot:{...invoice.snapshot,document_details:{place_of_supply:'Maharashtra'}}});assert.match(interstate,/IGST/);assert.doesNotMatch(interstate,/CGST|SGST/);
});
test('HSN summary includes damages and reconciles rounded tax components',async()=>{
 const {invoiceTaxSummary}=await import('../src/rental/invoice-reference');
 const result=invoiceTaxSummary({...invoice.snapshot,lines:[{hsn:'A',amount:'0.03'},{hsn:'B',amount:'0.03'}],damages:[{hsn:'A',amount:'0.03'}],subtotal:'0.09',gst_amount:'0.02'});
 assert.deepEqual(result.map(r=>[r.hsn,r.taxable]),[['A','0.06'],['B','0.03']]);
 assert.equal(result.reduce((n,r)=>n+Number(r.total),0),0.02);
 for(const i of [0,1])assert.equal(result.reduce((n,r)=>n+Number(r.components[i]),0),0.01);
});

test('invoice uses GST billing address and blank site falls back to the same address',async()=>{
 const text=await pdfText({...invoice,snapshot:{...invoice.snapshot,site_name:'Ledger site name',document_details:{ship_to:'   '}}});
 assert.match(text,/Buyer \(Bill to\)\nExample customer\nSample address/);
 assert.match(text,/Consignee \(Ship to\)\nExample customer\nSample address/);
 assert.doesNotMatch(text,/Ledger site name|Rental subtotal|Taxable subtotal|Grand Total|Payment Received|Outstanding/);
 for(const label of ['Total Amount','Taxable Amount','CGST 9%','SGST 9%','Round Off','Net Amount','Amount in words:'])assert.ok(text.includes(label),label);
});
test('discount is shown before taxable amount and declaration is independent of terms',async()=>{
 const snapshot={...invoice.snapshot,discount_amount:100,subtotal:'3603.50',gst_amount:'648.63',grand_total:'4252.13',company:{...invoice.snapshot.company,invoice_declaration:'Invoice declaration text',terms:'Quotation terms only'}};
 const text=await pdfText({...invoice,snapshot});assert.ok(text.indexOf('Discount')<text.indexOf('Taxable Amount'));assert.match(text,/-100.00/);assert.match(text,/4252.00/);assert.match(text,/Invoice declaration text/);assert.doesNotMatch(text,/Quotation terms only/);
 const {invoiceTaxSummary}=await import('../src/rental/invoice-reference');const grouped=invoiceTaxSummary({...snapshot,lines:[{hsn:'A',amount:2000},{hsn:'B',amount:1703.5}]});
 assert.equal(grouped.reduce((s,r)=>s+Number(r.taxable),0),3603.5);assert.equal(grouped.reduce((s,r)=>s+Number(r.total),0),648.63);
});
