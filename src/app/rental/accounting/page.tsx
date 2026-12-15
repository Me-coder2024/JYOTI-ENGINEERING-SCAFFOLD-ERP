import {workspacePage} from '@/shared/workspace-page';
import {companyContext} from '@/shared/company-context';
import {accountingState} from '@/rental/accounting';
import SharedShell from '@/shared/shell';
import AccountingApp from '@/rental/accounting-ui';
export const dynamic='force-dynamic';
export const metadata={title:'Rental accounts | Jyoti ERP'};
export default async function Page(){
 const {user,directory,schema}=await workspacePage(true);
 const initialData=schema?await companyContext.run(schema,accountingState):undefined;
 return <SharedShell user={user} module="Rental ERP" directory={directory}>
   <AccountingApp user={user} isOwner={user.role==='OWNER'} initialData={initialData}/>
 </SharedShell>;
}
