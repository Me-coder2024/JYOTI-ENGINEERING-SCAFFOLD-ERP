import {AsyncLocalStorage} from 'node:async_hooks';
export const companyContext=new AsyncLocalStorage<string>();
export function companySchema(schema:string){
 if(schema!=='public'&&!/^company_[a-f0-9]{32}$/.test(schema))throw Error('Invalid company schema');
 return '"'+schema+'"';
}
