'use client';
// Set before business components mount. A tab keeps its own selection even if
// another tab changes the saved default company cookie.
let selectedCompany='';
export function getClientCompany(){return selectedCompany||'00000000-0000-4000-8000-000000000001';}
export function setClientCompany(id:string){selectedCompany=id;}
export function companyUrl(path:string):string;
export function companyUrl(path:string|undefined):string|undefined;
export function companyUrl(path:string|undefined){
 if(path===undefined)return undefined;
 if(!path.startsWith('/api/')||path.startsWith('/api/shared/')||path.startsWith('/api/companies'))return path;
 if(!selectedCompany)return path;
 return path+(path.includes('?')?'&':'?')+'company='+encodeURIComponent(selectedCompany);
}
export function companyFetch(path:string,init?:RequestInit){
 if(!selectedCompany)throw Error('Select a company before continuing.');
 const headers=new Headers(init?.headers);headers.set('x-erp-company',selectedCompany);
 return fetch(path,{...init,headers});
}
