import {NextRequest,NextResponse} from 'next/server';
import {globalPool} from '@/lib/db';
import {sessionUser} from '@/shared/auth-server';
import {AccessError} from '@/shared/access';
import {errorResponse,sameOrigin} from '@/shared/guards';
import {createCompany,defaultCompanyId,listCompanies,resolveCompany,saveCompanyMembers} from '@/shared/companies';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=60;
async function userFor(req:NextRequest){const user=await sessionUser(req.cookies.get('erp_session')?.value);if(!user)throw new AccessError('Please sign in.',401);return user;}
export async function GET(req:NextRequest){try{
 const user=await userFor(req),companies=await listCompanies(user),selected=req.cookies.get('erp_company')?.value||defaultCompanyId;
 const staff=user.role==='OWNER'?(await globalPool.query("SELECT id,name FROM public.erp_users WHERE is_active AND role<>'OWNER' ORDER BY name")).rows:[];
 const members=user.role==='OWNER'?(await globalPool.query('SELECT * FROM public.erp_company_members')).rows:[];
 return NextResponse.json({companies:companies.map(({id,name})=>({id,name})),selected:companies.some(c=>c.id===selected)?selected:companies[0]?.id,staff,members},{headers:{'Cache-Control':'private, no-store'}});
}catch(e){return errorResponse(e);}}
export async function POST(req:NextRequest){try{
 sameOrigin(req);const user=await userFor(req),data=await req.json();
 if(data.action==='create')return NextResponse.json(await createCompany(user,data));
 if(data.action==='members')return NextResponse.json(await saveCompanyMembers(user,data));
 if(data.action!=='switch')throw new AccessError('Unknown company action.');
 await resolveCompany(user,data.id);
 const result=NextResponse.json({ok:true});result.cookies.set('erp_company',data.id,{httpOnly:true,sameSite:'strict',secure:req.nextUrl.protocol==='https:',path:'/',maxAge:31536000});return result;
}catch(e){return errorResponse(e);}}
