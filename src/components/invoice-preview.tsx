'use client';

import {useEffect,useRef,useState} from 'react';
import {getDocument,GlobalWorkerOptions,type PDFDocumentProxy,type PDFDocumentLoadingTask} from 'pdfjs-dist';
import {ChevronLeft,ChevronRight,ZoomIn,ZoomOut} from 'lucide-react';
import {companyFetch} from '@/shared/company-client';

// Both this client-only chunk and the worker load when an invoice opens.
// The original PDF stays on the same origin and never goes to a third-party viewer.
GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();

export default function InvoicePreview({id}:{id:string}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const panel=useRef<HTMLDivElement>(null);
 const [pdf,setPdf]=useState<PDFDocumentProxy>();
 const [number,setNumber]=useState(1);
 const [zoom,setZoom]=useState(100);
 const [busy,setBusy]=useState(true);
 const [failed,setFailed]=useState(false);

 useEffect(()=>{
   const controller=new AbortController();
   let task:PDFDocumentLoadingTask|undefined;
   async function load(){
     const response=await companyFetch(`/api/invoices/${id}/pdf?preview=1`,{cache:'no-store',signal:controller.signal});
     if(!response.ok||!response.headers.get('content-type')?.includes('application/pdf'))throw Error('Unavailable PDF');
     const data=await response.arrayBuffer();
     if(controller.signal.aborted)return;
     task=getDocument({data,useSystemFonts:true,useWasm:false});
     const document=await task.promise;
     if(!controller.signal.aborted)setPdf(document);
   }
   load().catch(()=>{if(!controller.signal.aborted)setFailed(true);});
   return ()=>{controller.abort();void task?.destroy();};
 },[id]);

 useEffect(()=>{
   if(!pdf)return;
   let cancelled=false;
   let cancel:(()=>void)|undefined;
   setBusy(true);
   async function render(document:PDFDocumentProxy){
     const page=await document.getPage(number);
     if(cancelled||!canvas.current)return;
     const element=canvas.current;
     const viewport=page.getViewport({scale:2.5});
     element.width=Math.ceil(viewport.width);
     element.height=Math.ceil(viewport.height);
     const task=page.render({canvas:element,viewport});
     cancel=()=>task.cancel();
     await task.promise;
     if(!cancelled){
       panel.current?.scrollTo(0,0);
       setBusy(false);
     }
   }
   render(pdf).catch(()=>{if(!cancelled)setFailed(true);});
   return ()=>{cancelled=true;cancel?.();};
 },[pdf,number]);

 if(failed)return <p role="alert">The preview could not load here. Open the full-size invoice below.</p>;
 return <div className="invoice-preview" aria-label="Invoice print preview" role="region">
   <div className="invoice-preview-tools">
     <button type="button" aria-label="Previous page" disabled={busy||number===1} onClick={()=>setNumber(number-1)}><ChevronLeft size={17}/></button>
     <span aria-live="polite">{pdf?`Page ${number} of ${pdf.numPages}`:'Loading PDF…'}</span>
     <button type="button" aria-label="Next page" disabled={busy||!pdf||number===pdf.numPages} onClick={()=>setNumber(number+1)}><ChevronRight size={17}/></button>
     <button type="button" aria-label="Zoom out" disabled={busy||zoom<=75} onClick={()=>setZoom(zoom-25)}><ZoomOut size={16}/></button>
     <span>{zoom}%</span>
     <button type="button" aria-label="Zoom in" disabled={busy||zoom>=200} onClick={()=>setZoom(zoom+25)}><ZoomIn size={16}/></button>
   </div>
   <div className="invoice-preview-page" ref={panel} aria-busy={busy}>
    {busy&&<p role="status">Preparing invoice preview…</p>}
    <canvas ref={canvas} role="img" aria-label={`Invoice page ${number}`} style={{width:zoom+'%',display:busy?'none':'block'}}/>
   </div>
 </div>;
}
