import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import { sessionUser, workspaceSession, type WorkspaceSession } from './auth-server';
import { ZodError } from 'zod';
import { allowed, AccessError, canManageUsers } from './access';
import {randomUUID} from 'node:crypto';
export async function requirePage(module:'rental'|'manufacturing'|'owner') {const user=await sessionUser((await cookies()).get('erp_session')?.value);if(!user)redirect('/login');if(!(module==='owner'?canManageUsers(user):allowed(user.role,module)))redirect('/rental');return user;}
// One lookup for a single request, never a cache shared by two users or requests.
const requestSessions = new WeakMap<NextRequest,WorkspaceSession>();
export async function requireWorkspace(req:NextRequest) {
 const session=requestSessions.get(req)??await workspaceSession(req.cookies.get('erp_session')?.value);
 if(!session)throw new AccessError('Please sign in.',401);
 if(!allowed(session.user.role,'rental'))throw new AccessError('Access denied for this module.',403);
 requestSessions.set(req,session);
 return session;
}
export async function requireApi(req:NextRequest,module:'rental'|'manufacturing'|'owner') {
 const user=requestSessions.get(req)?.user??await sessionUser(req.cookies.get('erp_session')?.value);
 if(!user)throw new AccessError('Please sign in.',401);
 if(!(module==='owner'?canManageUsers(user):allowed(user.role,module)))throw new AccessError('Access denied for this module.',403);
 return user;
}

export function sameOrigin(req:NextRequest) {
 const origin=req.headers.get('origin');
 if(req.headers.get('sec-fetch-site')==='cross-site')throw new AccessError('Untrusted request origin.',403);
 if(!origin)return;
 let parsed:URL;
 try{parsed=new URL(origin);}catch{throw new AccessError('Untrusted request origin.',403);}
 if(!['https:','http:'].includes(parsed.protocol)||parsed.host!==req.headers.get('host')||origin!==parsed.origin)
   throw new AccessError('Untrusted request origin.',403);
}

export function errorResponse(error:unknown) {
 const e=error as {code?:string;constraint?:string}|null;
 const fail=(message:string,status:number)=>Response.json({error:message},{status,headers:{'Cache-Control':'private, no-store'}});
 if(error instanceof AccessError)return fail(error.message,error.status);
 if(error instanceof ZodError)return fail(error.issues.slice(0,5).map(i=>i.message).join('; '),400);
 if(error instanceof SyntaxError)return fail('The request could not be read. Please check the form and try again.',400);
 if(e?.code==='23505')return fail(e.constraint==='customers_unique_gstin'?'This GST number already belongs to another customer. Open the existing profile.':'This record already exists. Refresh the list before trying again.',409);
 if(e?.code==='23503')return fail('This record is referenced by another document. Refresh the page and review its history.',409);
 const reference=randomUUID();
 const code=typeof e?.code==='string'&&/^[A-Z0-9]{5}$/.test(e.code)?e.code:'UNKNOWN';
 console.error('ERP request failed',{reference,code});
 return fail('Unable to complete this request. Please retry. If it continues, contact your administrator with reference '+reference,500);
}
