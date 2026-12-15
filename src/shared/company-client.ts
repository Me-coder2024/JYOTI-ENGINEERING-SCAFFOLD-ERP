'use client';
// Set before business components mount. A tab keeps its own selection even if
// another tab changes the saved default company cookie.
let selectedCompany='',signedInUser='';
export function getClientUser(){return signedInUser;}
export function getClientCompany(){return selectedCompany||'00000000-0000-4000-8000-000000000001';}
export function setClientCompany(id:string,userId=''){selectedCompany=id;signedInUser=userId;}
export function companyUrl(path:string,companyId?:string):string;
export function companyUrl(path:string|undefined,companyId?:string):string|undefined;
export function companyUrl(path:string|undefined,companyId=selectedCompany){
 if(path===undefined)return undefined;
 if(!path.startsWith('/api/')||path.startsWith('/api/shared/')||path.startsWith('/api/companies'))return path;
 if(!companyId)return path;
 return path+(path.includes('?')?'&':'?')+'company='+encodeURIComponent(companyId);
}
export async function companyFetch(path:string,init?:RequestInit){
 if(!selectedCompany)throw Error('Select a company before continuing.');
 const headers=new Headers(init?.headers);headers.set('x-erp-company',selectedCompany);
 const result=await fetch(path,{...init,headers});
 if(result.status===401)window.location.replace('/login');
 return result;
}
