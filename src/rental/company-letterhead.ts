import {readFile} from 'node:fs/promises';
import {rgb,type PDFDocument,type PDFFont,type PDFImage,type PDFPage} from 'pdf-lib';
type Company=Record<string,any>;
export const letterheadDetails=(c:Company)=>[c.unit1,c.unit2,
 [c.mobile?'Phone / Mobile: '+c.mobile:'',c.gst_no?'GSTIN: '+c.gst_no+'    State Code: '+String(c.gst_no).slice(0,2):''].filter(Boolean).join('    '),
 c.email?'Email: '+c.email:'',c.website?'Web: '+c.website:''].filter(Boolean);
const clean=(v:unknown)=>String(v??'').replaceAll('₹','INR ').replace(/[–—]/g,'-').replace(/[^\x20-\x7e\n]/g,'');
export async function companyLetterhead(pdf:PDFDocument,c:Company,font:PDFFont,bold:PDFFont){
 let logo:PDFImage|undefined;
 try{if(c.logo?.startsWith('data:image/jpeg;'))logo=await pdf.embedJpg(Buffer.from(c.logo.split(',')[1],'base64'));else if(c.logo?.startsWith('data:image/png;'))logo=await pdf.embedPng(Buffer.from(c.logo.split(',')[1],'base64'));else if(c.use_default_branding!==false)logo=await pdf.embedPng(await readFile('public/branding/jyoti-logo.png'));}catch{}
 function wrap(value:string,width:number){const out:string[]=[];for(const paragraph of clean(value).split('\n')){let line='';for(const word of paragraph.split(' ')){if(font.widthOfTextAtSize(line+' '+word,8)>width&&line){out.push(line);line='';}for(const ch of (line?' ':'')+word){if(font.widthOfTextAtSize(line+ch,8)>width&&line){out.push(line);line='';}line+=ch;}}out.push(line);}return out;}
 return (page:PDFPage,x:number,top:number,width:number)=>{
  const logoWidth=96,boxX=x+logoWidth,boxWidth=width-logoWidth;
  const lines=wrap(letterheadDetails(c).join('\n'),boxWidth-10),height=Math.max(96,38+lines.length*11);
  if(logo){const size=logo.scaleToFit(90,96);page.drawImage(logo,{x,y:top-size.height,width:size.width,height:size.height});}
  page.drawRectangle({x:boxX+1,y:top-32,width:boxWidth-2,height:31,color:rgb(.83,.83,.83)});
  const name=clean(c.name||'Company');let size=22;while(bold.widthOfTextAtSize(name,size)>boxWidth-12&&size>8)size--;
  page.drawText(name,{x:boxX+(boxWidth-bold.widthOfTextAtSize(name,size))/2,y:top-4-size,size,font:bold});
  lines.forEach((line,i)=>page.drawText(line,{x:boxX+(boxWidth-font.widthOfTextAtSize(line,8))/2,y:top-43-i*11,size:8,font}));
  return top-height;
 };
}
