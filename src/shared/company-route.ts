import type {NextRequest} from 'next/server';
import {companyContext} from './company-context';
import {sessionUser} from './auth-server';
import {AccessError} from './access';
import {errorResponse} from './guards';
import {resolveCompany,defaultCompanyId} from './companies';
export function withCompanyRoute<T extends unknown[]>(handler:(req:NextRequest,...args:T)=>Promise<Response>){
 return async(req:NextRequest,...args:T)=>{
  try{
   const user=await sessionUser(req.cookies.get('erp_session')?.value);if(!user)throw new AccessError('Please sign in.',401);
   const id=req.headers.get('x-erp-company')||req.nextUrl.searchParams.get('company')||req.cookies.get('erp_company')?.value||defaultCompanyId;
   const company=await resolveCompany(user,id);
   return await companyContext.run(company.schema_name,()=>handler(req,...args));
  }catch(e){return errorResponse(e);}
 };
}
