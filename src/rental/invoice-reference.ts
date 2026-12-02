import {roundDraft} from './invoice-rounding';
import {invoiceTax,stateName} from './invoice-tax';
import {readFile} from 'node:fs/promises';
import {PDFDocument,StandardFonts,rgb,type PDFPage,type PDFImage} from 'pdf-lib';
import ExcelJS from 'exceljs';
import Decimal from 'decimal.js';
import {amountWords} from './print-documents';
type Row=Record<string,any>;
const money=(n:unknown)=>new Decimal(String(n||0)).toFixed(2);
const clean=(s:unknown)=>String(s??'').replaceAll('₹','INR ').replaceAll('×','x').replace(/[–—]/g,'-').replace(/[^\x20-\x7e\n]/g,'');
const date=(s:unknown)=>{const [y,m,d]=String(s||'').slice(0,10).split('-');return d?`${d}/${m}/${y.slice(-2)}`:'';};
export function invoiceRows(s:Row):any[][]{return [...s.lines.map((r:Row)=>[[r.name,r.formula].filter(Boolean).join('\n'),r.hsn||'',r.start,r.end,r.days,r.quantity,r.rate,s.gst_percent,r.amount]),...(s.damages||[]).map((r:Row)=>[r.name+' (damage)',r.hsn||'',r.date,r.date,1,r.quantity,r.price,s.gst_percent,r.amount])];}
export function invoiceTaxSummary(s:Row){
 const tax=invoiceTax(s),groups=new Map<string,Decimal>();
 for(const r of [...s.lines,...(s.damages||[])])groups.set(r.hsn||'',(groups.get(r.hsn||'')||new Decimal(0)).add(r.amount));
 const entries=[...groups],gross=entries.reduce((sum,[,v])=>sum.add(v),new Decimal(0)),base=new Decimal(s.subtotal||0);
 let cumulativeGross=new Decimal(0),allocatedBase=new Decimal(0);const allocatedTax=tax.components.map(()=>new Decimal(0));
 return entries.map(([hsn,value],index)=>{
  cumulativeGross=cumulativeGross.add(value);
  // Allocate the discounted taxable amount across HSN groups, retaining exact totals.
  const cumulativeBase=index===entries.length-1?base:gross.isZero()?new Decimal(0):cumulativeGross.mul(base).div(gross).toDecimalPlaces(2);
  const taxable=cumulativeBase.sub(allocatedBase);allocatedBase=cumulativeBase;
  const components=tax.components.map((t,i)=>{const cumulativeTax=index===entries.length-1?new Decimal(t.amount):base.isZero()?new Decimal(0):cumulativeBase.mul(t.amount).div(base).toDecimalPlaces(2);const amount=cumulativeTax.sub(allocatedTax[i]);allocatedTax[i]=cumulativeTax;return amount.toFixed(2);});
  return {hsn,taxable:taxable.toFixed(2),components,total:components.reduce((sum,a)=>sum.add(a),new Decimal(0)).toFixed(2)};
 });
}
export async function referenceInvoicePdf(record:Row){
 record=roundDraft(record);
 const s=record.snapshot,c=s.company,b=s.customer,d={...s.document_details,tax_mode:invoiceTax(s).tax_mode},payments=record.payments||[];
 const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
 let logo:PDFImage|undefined;try{logo=c.logo?.startsWith('data:image/jpeg;')?await doc.embedJpg(Buffer.from(c.logo.split(',')[1],'base64')):await doc.embedPng(c.logo?.startsWith('data:image/png;')?Buffer.from(c.logo.split(',')[1],'base64'):await readFile('public/branding/jyoti-logo.png'));}catch{}
 let page:PDFPage,y=0;const left=24,right=571,width=547;
 function wrap(value:unknown,w:number,size=8,strong=false){const f=strong?bold:font,out:string[]=[];for(const para of clean(value).split('\n')){let line='';for(const char of para){if(f.widthOfTextAtSize(line+char,size)>w&&line){out.push(line);line='';}line+=char;}out.push(line);}return out;}
 function text(value:unknown,x:number,top:number,w:number,size=8,strong=false){const lines=wrap(value,w,size,strong);lines.forEach((line,i)=>page.drawText(line,{x,y:top-size-i*(size+3),size,font:strong?bold:font}));return lines.length*(size+3);}
 function centered(value:unknown,x:number,top:number,w:number,size=8,strong=false){const f=strong?bold:font;wrap(value,w,size,strong).forEach((line,i)=>page.drawText(line,{x:x+(w-f.widthOfTextAtSize(line,size))/2,y:top-size-i*(size+3),size,font:f}));}
 function box(x:number,top:number,w:number,h:number){page.drawRectangle({x,y:top-h,width:w,height:h,borderWidth:.6,borderColor:rgb(0,0,0)});}
 function row(values:unknown[],widths:number[],strong=false,paginate=false){const cells=values.map((v,i)=>wrap(v,widths[i]-8,8,strong));const count=Math.max(...cells.map(c=>c.length));let offset=0;while(offset<count){if(paginate&&y<57)nextItemPage();const take=paginate?Math.max(1,Math.min(count-offset,Math.floor((y-35-8)/11))):count;const h=Math.max(22,take*11+8);let x=left;cells.forEach((v,i)=>{if(paginate){for(const edge of [x,x+widths[i]])page.drawLine({start:{x:edge,y},end:{x:edge,y:y-h},thickness:.6});}else box(x,y,widths[i],h);if(paginate){v.slice(offset,offset+take).forEach((line,j)=>{const isItemName=i===0&&offset+j===0&&clean(values[0]).includes('\n');const tx=isItemName?x+4:x+widths[i]-4-(strong?bold:font).widthOfTextAtSize(line,8);page.drawText(line,{x:tx,y:y-12-j*11,size:8,font:strong?bold:font});});}else text(v.slice(offset,offset+take).join('\n'),x+4,y-4,widths[i]-8,8,strong);x+=widths[i];});y-=h;offset+=take;}}
 const widths=[239,35,50,50,25,45,30,73];
 function next(fullDetails=false,items=true){page=doc.addPage([595.28,841.89]);
  const name=clean(c.name||'JYOTI ENGINEERING');
  const details=[c.unit1,c.unit2,
   [c.mobile?'Phone / Mobile: '+c.mobile:'',c.gst_no?'State Code: '+String(c.gst_no).slice(0,2):''].filter(Boolean).join('    '),
   c.email?'Email: '+c.email:'',c.website?'Web: '+c.website:''].filter(Boolean).join('\n');
  const headerHeight=Math.max(96,38+wrap(details,449,8).length*11);
  if(logo){const size=logo.scaleToFit(90,96);page.drawImage(logo,{x:left,y:810-size.height,width:size.width,height:size.height});}
  box(120,810,451,headerHeight);page.drawRectangle({x:121,y:778,width:449,height:31,color:rgb(.83,.83,.83)});
  let size=22;while(bold.widthOfTextAtSize(name,size)>439&&size>9)size--;centered(name,126,806,439,size,true);
  centered(details,121,775,449,8);
  const titleTop=810-headerHeight-5;
  centered((record.status==='DRAFT'?'DRAFT - ':'')+'TAX INVOICE',left,titleTop,width,14,true);
  y=titleTop-24;
  if(fullDetails){
   const state=(party:Row)=>[party.state_name||stateName(party.state_code||String(party.gst_no||'').slice(0,2)), 'Code: '+(party.state_code||String(party.gst_no||'').slice(0,2)||'')].filter(Boolean).join(', ');
   const ship=['Consignee (Ship to)',b.name,String(d.ship_to||'').trim()||b.address,'GSTIN/UIN: '+(b.gst_no||''),'State: '+state(b)].filter(Boolean).join('\n');
   const buyer=['Buyer (Bill to)',b.name,b.address,'GSTIN/UIN: '+(b.gst_no||''),'State: '+state(b),'Place of Supply: '+(d.place_of_supply||b.place_of_supply||stateName(invoiceTax(s).place_of_supply_state))].filter(Boolean).join('\n');
   const blocks=[buyer,ship],heights=blocks.map(v=>wrap(v,290).length*11+10),totalHeight=heights.reduce((a,b)=>a+b,0);
   const fields=[['Invoice No.',record.invoice_no,'Dated',date(record.generated_at instanceof Date?record.generated_at.toISOString():record.generated_at)],['Delivery Note',d.delivery_note,'Mode/Terms of Payment',d.payment_terms],['Reference No. & Date',d.reference,'Other References',d.other_references],['Dispatch Doc No.',d.dispatch_document,'Delivery Note Date',date(d.delivery_date)],['Dispatched through',[d.dispatched_through,d.lr_number?'LR: '+d.lr_number:'',d.vehicle_no?'Vehicle: '+d.vehicle_no:''].filter(Boolean).join('\n'),'Destination',d.destination]];
   const fieldHeights=fields.map(f=>Math.max(34,...[f[0]+'\n'+(f[1]||''),f[2]+'\n'+(f[3]||'')].map(v=>wrap(v,115.5).length*11+8)));
   const termsHeight=Math.max(34,wrap('Terms of Delivery\n'+(d.delivery_terms||''),237).length*11+8);
   const rightHeight=fieldHeights.reduce((a,b)=>a+b,0)+termsHeight;
   heights[heights.length-1]+=Math.max(0,rightHeight-totalHeight);
   let top=y;blocks.forEach((v,i)=>{box(left,top,300,heights[i]);text(v,left+5,top-5,290);top-=heights[i];});
   top=y;fields.forEach((f,i)=>{for(let col=0;col<2;col++){box(324+col*123.5,top,123.5,fieldHeights[i]);text(f[col*2]+'\n'+(f[col*2+1]||''),328+col*123.5,top-4,115.5);}top-=fieldHeights[i];});
   box(324,top,247,Math.max(termsHeight,totalHeight-(y-top)));text('Terms of Delivery\n'+(d.delivery_terms||''),329,top-5,237);
   y-=Math.max(totalHeight,rightHeight);
  }else{row(['Invoice No.: '+record.invoice_no,'Date: '+date(record.generated_at instanceof Date?record.generated_at.toISOString():record.generated_at)],[350,197]);}
  if(items)row(['Item Name','HSN/\nSAC\nCode','From Date','To Date','Day','Hire\nPer Day\nPer Pcs','GST\n%','Amount'],widths);
 }
 next(true);
 const tableTop=y;
 function closeTable(){
  page.drawLine({start:{x:left,y},end:{x:right,y},thickness:.6});
 }
 function nextItemPage(){closeTable();next();}
 const entries:Row[]=[...s.lines,...(s.damages||[]).map((v:Row)=>({...v,name:v.name+' (damage)',start:v.date,end:v.date,days:1,rate:v.price}))];
 function itemCells(r:Row,label:string){
  const prefix=label?'\n':'',rate=new Decimal(r.rate);
  return [label+prefix+(r.formula||String(r.quantity)),prefix+(r.hsn||''),prefix+date(r.start),prefix+date(r.end),prefix+r.days,prefix+rate.toFixed(Math.max(2,rate.decimalPlaces())),prefix+s.gst_percent,prefix+money(r.amount)];
 }
 function itemHeight(cells:string[]){
  return Math.max(22,...cells.map((v,i)=>wrap(v,widths[i]-8).length*11+8));
 }
 for(let start=0;start<entries.length;){
  const first=entries[start];
  let end=start+1;
  while(end<entries.length&&entries[end].name===first.name&&entries[end].item_id===first.item_id)end++;
  const group=entries.slice(start,end).map((r,i)=>itemCells(r,i===0?r.name:''));
  const height=group.reduce((sum,cells)=>sum+itemHeight(cells),0);
  if(height<=tableTop-35&&height>y-35)nextItemPage();
  for(let i=0;i<group.length;i++){
   let cells=group[i];
   if(itemHeight(cells)>y-35&&y<tableTop){
    nextItemPage();
    if(i>0)cells=itemCells(entries[start+i],first.name+' (continued)');
   }
   row(cells,widths,false,true);
  }
  start=end;
 }
 closeTable();
 // Totals and tax summaries use the saved snapshot, never current prices.
 function ensure(height:number){if(y-height<42)next(false,false);}
 function fullBlock(value:string,size=8){const lines=wrap(value,width-10,size);while(lines.length){if(y<65)next(false,false);const count=Math.max(1,Math.min(lines.length,Math.floor((y-42-10)/(size+3))));const part=lines.splice(0,count),h=part.length*(size+3)+10;box(left,y,width,h);text(part.join('\n'),left+5,y-5,width-10,size);y-=h;}}
 const tax=invoiceTax(s);
 const totals:unknown[][]=[['Total Amount',money(new Decimal(s.rental_total||0).add(s.damage_total||0))]];
 if(Number(s.discount_amount))totals.push(['Discount', '-'+money(s.discount_amount)]);
 totals.push(['Taxable Amount',money(s.subtotal)],...tax.components.map(t=>[t.name+' '+t.rate+'%',t.amount]),['Round Off',(Number(s.round_off)>0?'+':'')+money(s.round_off)],['Net Amount',money(s.grand_total)]);
 for(const values of totals){ensure(22);row(values,[447,100],true);}
 fullBlock('Amount in words: '+amountWords(s.grand_total));
 const groups=invoiceTaxSummary(s),local=tax.tax_mode==='CGST_SGST';
 const taxWidths=local?[157,80,42,70,42,70,86]:[207,100,65,85,90];
 function taxHeader(){
  const h=36,span=local?112:150,base=local?237:307;
  for(const [x,w,label] of [[left,taxWidths[0],'HSN/SAC'],[left+taxWidths[0],taxWidths[1],'Taxable Value'],[left+base+(local?224:150),taxWidths.at(-1)!,'Total Tax Amount']] as const){box(x,y,w,h);text(label,x+4,y-4,w-8,8,true);}
  tax.components.forEach((t,i)=>{const x=left+base+i*span;box(x,y,span,16);centered(t.name==='SGST'?'SGST/UTGST':t.name,x,y-3,span,8,true);const rateWidth=local?42:65;box(x,y-16,rateWidth,20);box(x+rateWidth,y-16,span-rateWidth,20);text('Rate',x+4,y-20,rateWidth-8,8,true);text('Amount',x+rateWidth+4,y-20,span-rateWidth-8,8,true);});y-=h;
 }
 const lowerHeight=36+(groups.length+1)*22+wrap('Tax Amount (in words): '+amountWords(s.gst_amount),width-10).length*11+10+Math.max(wrap('Declaration\n'+(c.invoice_declaration??c.terms??''),270).length*11+10,145)+22;
 ensure(Math.min(lowerHeight,560));taxHeader();
 for(const g of groups){if(y<64){next(false,false);taxHeader();}row(local?[g.hsn,g.taxable,tax.components[0].rate+'%',g.components[0],tax.components[1].rate+'%',g.components[1],g.total]:[g.hsn,g.taxable,tax.components[0].rate+'%',g.components[0],g.total],taxWidths);}
 ensure(22);row(local?['Total',money(s.subtotal),'',tax.components[0].amount,'',tax.components[1].amount,money(s.gst_amount)]:['Total',money(s.subtotal),'',tax.components[0].amount,money(s.gst_amount)],taxWidths,true);
 fullBlock('Tax Amount (in words): '+amountWords(s.gst_amount));
 if(s.notes)fullBlock('Note: '+s.notes);
 if(payments.length)fullBlock('Receipt Detail: '+payments.map((p:Row)=>`${date(p.date)} ${p.voucher_no}: INR ${money(p.total)}`).join('\n'));
 const declaration=wrap('Declaration\n'+(c.invoice_declaration??c.terms??''),270);
 const bank=wrap(["Company's Bank Details", "A/c Holder's Name: "+(c.bank_account_holder||c.name||''),'Bank Name: '+(c.bank_name||''),'A/c No.: '+(c.bank_account||''),'Branch & IFS Code: '+[c.bank_branch,c.bank_ifsc].filter(Boolean).join(' / ')].join('\n'),257);
 // Split unusually long declarations rather than clipping signatures or footer.
 while(declaration.length>25){ensure(285);const part=declaration.splice(0,25);fullBlock(part.join('\n'));}
 const bankHeight=bank.length*11+10,footerHeight=Math.max(declaration.length*11+10,bankHeight+65);
 ensure(footerHeight+22);box(left,y,280,footerHeight);text(declaration.join('\n'),left+5,y-5,270);
 box(304,y,267,bankHeight);text(bank.join('\n'),309,y-5,257);
 box(304,y-bankHeight,267,footerHeight-bankHeight);text('for '+c.name,309,y-bankHeight-5,257,9,true);text('Authorised Signatory',450,y-footerHeight+18,116);
 y-=footerHeight;centered('This is a Computer Generated Invoice',left,y-6,width,8);y-=22;
 const pages=doc.getPages();
 pages.forEach((p,i)=>{
  const count='Page '+(i+1)+' of '+pages.length;
  const shade=rgb(.3,.3,.3);
  p.drawLine({start:{x:left,y:28},end:{x:right,y:28},thickness:.45,color:rgb(.7,.7,.7)});
  p.drawText(String(record.invoice_no),{x:left,y:15,size:7,font,color:shade});
  const credit='Powered by SnapAi';
  p.drawText(credit,{x:left+(width-font.widthOfTextAtSize(credit,7))/2,y:15,size:7,font,color:shade});
  p.drawText(count,{x:right-font.widthOfTextAtSize(count,7),y:15,size:7,font,color:shade});
 });
 return doc.save();
}
export async function invoiceExcel(record:Row){
 record=roundDraft(record);
 const s=record.snapshot,c=s.company,b=s.customer,book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Invoice');
 sheet.columns=[32,15,15,15,10,12,16,12,18].map(width=>({width}));
 const line=(value:string)=>{const r=sheet.addRow([value]);sheet.mergeCells(r.number,1,r.number,9);r.alignment={wrapText:true,vertical:'middle'};r.height=Math.max(23,Math.ceil(value.length/110)*16);return r;};
 line(c.name).font={bold:true,size:18};line([c.unit1,c.unit2,c.mobile,c.email].filter(Boolean).join(' | '));line('TAX INVOICE '+record.invoice_no+' | '+record.status+' | '+date(record.generated_at instanceof Date?record.generated_at.toISOString():record.generated_at));
 line('Customer: '+b.name);if(s.site_name)line('Site: '+s.site_name);line('Bill to: '+(b.address||''));line('Ship to: '+(String(s.document_details?.ship_to||'').trim()||b.address||''));line('Customer GST: '+(b.gst_no||'-')+' | State: '+(b.state_code||'-'));line('Company GST: '+(c.gst_no||'-'));line('Billing period: '+s.period_start+' to '+s.period_end);
 const header=sheet.addRow(['Item Name','HSN/SAC','From Date','To Date','Days','Quantity','Hire/day/pc','GST %','Amount']);header.font={bold:true};header.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFD9D9D9'}};
 invoiceRows(s).forEach(r=>sheet.addRow(r.map((v,i)=>i>=4?Number(v):String(v))));
 sheet.getColumn(7).numFmt='0.0000';sheet.getColumn(9).numFmt='0.00';
 sheet.addRow(['Total Amount','','','','','','','',new Decimal(s.rental_total||0).add(s.damage_total||0).toNumber()]);
 if(Number(s.discount_amount))sheet.addRow(['Discount','','','','','','','',-Number(s.discount_amount)]);
 sheet.addRow(['Taxable Amount','','','','','','','',Number(s.subtotal)]);
 if(invoiceTax(s).tax_mode==='CGST_SGST'){const half=new Decimal(s.gst_amount).div(2).toDecimalPlaces(2);sheet.addRow(['CGST '+new Decimal(s.gst_percent).div(2)+'%','','','','','','','',half.toNumber()]);sheet.addRow(['SGST '+new Decimal(s.gst_percent).div(2)+'%','','','','','','','',new Decimal(s.gst_amount).sub(half).toNumber()]);}else sheet.addRow([(invoiceTax(s).tax_mode==='IGST'?'IGST':'GST')+' '+s.gst_percent+'%','','','','','','','',Number(s.gst_amount)]);
 sheet.addRow(['Round Off','','','','','','','',Number(s.round_off||0)]);
 sheet.addRow(['Net Amount','','','','','','','',Number(s.grand_total)]);
 line('Amount in words: '+amountWords(s.grand_total));line('Notes: '+(s.notes||''));
 for(const [k,v] of Object.entries(s.document_details||{}))if(v)line(k.replaceAll('_',' ')+': '+v);
 line('Bank: '+(c.bank_name||'')+' | Account: '+(c.bank_account||'')+' | IFSC: '+(c.bank_ifsc||''));line('Declaration: '+(c.invoice_declaration??c.terms??''));
 const receipts=book.addWorksheet('Payment history');receipts.columns=[{header:'Date',key:'date',width:18},{header:'Voucher reference',key:'voucher_no',width:30},{header:'Amount allocated',key:'total',width:22}];for(const p of record.payments||[])receipts.addRow({...p,total:Number(p.total)});receipts.getColumn(3).numFmt='0.00';
 sheet.eachRow(r=>r.eachCell(cell=>{cell.alignment={...cell.alignment,vertical:'top',wrapText:true};cell.border={bottom:{style:'hair',color:{argb:'FFCCCCCC'}}};}));sheet.pageSetup={paperSize:9,orientation:'portrait',fitToPage:true,fitToWidth:1,fitToHeight:0,printTitlesRow:`1:${header.number}`};book.creator='Jyoti ERP';return new Uint8Array(await book.xlsx.writeBuffer());
}
