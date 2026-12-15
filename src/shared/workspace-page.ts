import {cookies} from 'next/headers';
import {redirect} from 'next/navigation';
import {allowed,can} from './access';
import {workspaceSession} from './auth-server';
import {defaultCompanyId} from './companies';

export async function workspacePage(accounts=false) {
 const jar=await cookies();
 const session=await workspaceSession(jar.get('erp_session')?.value);
 if(!session||!allowed(session.user.role,'rental'))redirect('/login');
 const {user,companies}=session;
 if(accounts&&!can(user,'accounts'))redirect('/rental');
 const requested=jar.get('erp_company')?.value||defaultCompanyId;
 const selected=companies.find(c=>c.id===requested)??companies[0];
 // The database schema is server-only. Staff assignments load on demand in the owner editor.
 const directory={companies:companies.map(({id,name})=>({id,name})),selected:selected?.id||'',members:[],staff:[]};
 return {user,directory,schema:selected?.schema_name};
}
