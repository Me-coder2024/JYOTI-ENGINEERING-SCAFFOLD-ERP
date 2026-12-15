import { NextRequest, NextResponse } from 'next/server';
import { sessionUser } from './shared/auth-server';
import { allowed, homeFor } from './shared/access';
// Dynamic ERP pages receive a new script nonce on every request. The public sign-in
// page keeps static rendering, and inline PDFs can use the browser's own viewer.
function privatePage(req:NextRequest) {
 const nonce=Buffer.from(crypto.randomUUID()).toString('base64');
 const policy=[
  "default-src 'self'",
  `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV==='development'?" 'unsafe-eval'":''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self'",
  "worker-src 'self'", "frame-src 'self'", "frame-ancestors 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'"
 ].join('; ');
 const headers=new Headers(req.headers);
 headers.set('Content-Security-Policy',policy);
 const response=NextResponse.next({request:{headers}});
 response.headers.set('Content-Security-Policy',policy);
 response.headers.set('Cache-Control','private, no-store');
 return response;
}
export async function proxy(req:NextRequest) {
 const path=req.nextUrl.pathname;
 if(path.startsWith('/api/manufacturing'))return NextResponse.json({error:'Manufacturing has been retired.'},{status:410});
 if(path.startsWith('/manufacturing')||path==='/modules')return NextResponse.redirect(new URL('/rental',req.url));
 if(path==='/api/login')return NextResponse.json({error:'Use the shared login at /login.'},{status:403});
 if(path==='/api/logout')return NextResponse.rewrite(new URL('/api/shared/logout',req.url));
 if(path==='/api/shared/login'||path==='/api/shared/logout')return NextResponse.next();
 const token=req.cookies.get('erp_session')?.value;
 if(path==='/login'){
  const user=await sessionUser(token);
  return user&&allowed(user.role,'rental')?NextResponse.redirect(new URL(homeFor(user.role),req.url)):NextResponse.next();
 }
 // This is only an inexpensive routing check. Pages and API handlers validate the
 // session, current permissions and company membership before reading any records.
 if(!token)return path.startsWith('/api/')?NextResponse.json({error:'Please sign in.'},{status:401}):NextResponse.redirect(new URL('/login',req.url));
 if(path==='/')return NextResponse.redirect(new URL('/rental',req.url));
 return path.startsWith('/api/')?NextResponse.next():privatePage(req);
}
export const config={matcher:['/','/login','/modules','/users/:path*','/rental/:path*','/manufacturing/:path*','/api/:path*']};
