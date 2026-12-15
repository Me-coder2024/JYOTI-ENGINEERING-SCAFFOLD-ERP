import type {NextRequest} from 'next/server';
import {z} from 'zod';
import {companyContext} from './company-context';
import {AccessError} from './access';
import {errorResponse,requireWorkspace} from './guards';
import {defaultCompanyId} from './companies';

export function withCompanyRoute<T extends unknown[]>(handler:(req:NextRequest,...args:T)=>Promise<Response>){
 return async(req:NextRequest,...args:T)=>{
  const start=performance.now();
  try{
   const {companies}=await requireWorkspace(req);
   const id=req.headers.get('x-erp-company')||req.nextUrl.searchParams.get('company')||req.cookies.get('erp_company')?.value||defaultCompanyId;
   if(!z.string().uuid().safeParse(id).success)throw new AccessError('Invalid company.',400);
   const company=companies.find(c=>c.id===id);
   if(!company)throw new AccessError('You do not have access to this company.',403);
   const authorized=performance.now();
   const result=await companyContext.run(company.schema_name,()=>handler(req,...args));
   result.headers.set('Cache-Control','private, no-store');
   result.headers.append('Server-Timing',`access;dur=${Math.round(authorized-start)}, total;dur=${Math.round(performance.now()-start)}`);
   return result;
  }catch(e){return errorResponse(e);}
 };
}
