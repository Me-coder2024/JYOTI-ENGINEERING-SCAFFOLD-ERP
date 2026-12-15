import RentalApp from '@/components/rental-app';
import SharedShell from '@/shared/shell';
import {workspacePage} from '@/shared/workspace-page';
import {companyContext} from '@/shared/company-context';
import {can} from '@/shared/access';
import {workspaceState} from '@/rental/workspace-state';
export const dynamic='force-dynamic';

export default async function RentalWrapper({searchParams}:{searchParams:Promise<{view?:string}>}){
 const {user,directory,schema}=await workspacePage();
 const customers=(await searchParams).view==='Customers' && can(user,'customers');
 const initialData=schema?await companyContext.run(schema,()=>workspaceState(user,customers?'customers':'gateway')):undefined;
 return <SharedShell user={user} module="Rental ERP" directory={directory}>
   <RentalApp user={user} isOwner={user.role==='OWNER'} initialData={initialData} initialView={customers?'Customers':'Overview'} companyId={directory.selected}/>
 </SharedShell>;
}
