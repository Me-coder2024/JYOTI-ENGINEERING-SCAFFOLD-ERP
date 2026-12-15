'use client';
import {useEffect,useLayoutEffect,useState,type ReactNode} from 'react';
import {Building2,Plus,Users} from 'lucide-react';
import type {User} from './access';
import {setClientCompany} from './company-client';
export type Directory={companies:{id:string;name:string}[];selected:string;staff:{id:string;name:string}[];members:{company_id:string;user_id:string}[]};
async function api(data?:unknown):Promise<any>{
 const r=await fetch('/api/companies',data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{cache:'no-store'});
 const body=await r.json();if(!r.ok)throw Error(body.error||'Unable to load companies.');return body;
}
export default function CompanyWorkspace({user,children,initialDirectory}:{user:User;children:ReactNode;initialDirectory?:Directory}){
 const [directory,setDirectory]=useState<Directory|null>(initialDirectory??null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[mode,setMode]=useState<'create'|'members'|null>(null);
 const [name,setName]=useState(''),[copyCustomers,setCopyCustomers]=useState(false),[copyItems,setCopyItems]=useState(false),[members,setMembers]=useState<string[]>([]),[requestId,setRequestId]=useState('');
 useLayoutEffect(()=>{setClientCompany(directory?.selected||'',user.id);},[directory?.selected,user.id]);
 async function load(){
  const d:Directory=await api();
  // Do not switch this tab to a different company's cookie when editing access.
  if(directory?.selected && d.companies.some(c=>c.id===directory.selected))d.selected=directory.selected;
  setDirectory(d);
  return d;
 }
 useEffect(()=>{
  if(initialDirectory)return;
  let active=true;
  api().then((d:Directory)=>{if(active)setDirectory(d);}).catch(e=>{if(active)setError(e.message);});
  return()=>{active=false;};
 },[initialDirectory]);
 async function switchCompany(id:string){setBusy(true);setError('');try{await api({action:'switch',id});window.location.reload();}catch(e){setError((e as Error).message);setBusy(false);}}
 async function open(next:'create'|'members'){
  setBusy(true);setError('');
  try{
   const current=await load();
   setName('');setCopyCustomers(false);setCopyItems(false);setRequestId(crypto.randomUUID());
   setMembers(next==='members'?current.members.filter(m=>m.company_id===current.selected).map(m=>m.user_id):[]);
   setMode(next);
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 return <><div className="company-controls"><section className="company-toolbar" aria-label="Company workspace">
  {directory&&directory.companies.length>0&&<><label className="company-picker"><span className="company-picker-icon"><Building2 size={19}/></span><span className="company-picker-field"><span className="company-picker-caption">Active company</span><select aria-label="Active company" value={directory.selected} disabled={busy||!!mode} onChange={e=>void switchCompany(e.target.value)}>{directory.companies.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></span></label>
   {user.role==='OWNER'&&<div className="company-toolbar-actions"><button className="company-create-button" disabled={busy} onClick={()=>open('create')}><Plus size={15}/>Create company</button><button disabled={busy} onClick={()=>open('members')}><Users size={15}/>Company access</button></div>}</>}
  {!directory&&!error&&<span>Loading companies…</span>}
  {directory&&!directory.companies.length&&<p>No companies are assigned to your account. Ask the owner to grant company access.</p>}
  {error&&<p role="alert">{error} {!directory&&<button onClick={()=>{setError('');void load().catch(e=>setError(e.message));}}>Retry</button>}</p>}
 </section>
 {mode&&directory&&<section className="company-editor"><h2>{mode==='create'?'Create a separate company':'Company access'}</h2>
  <form onSubmit={async e=>{e.preventDefault();if(busy)return;setBusy(true);setError('');try{
   if(mode==='create'){const created=await api({action:'create',id:requestId,name,source_id:directory.selected,copy_customers:copyCustomers,copy_items:copyItems,member_ids:members});await switchCompany(created.id);}
   else{await api({action:'members',id:directory.selected,member_ids:members});await load();setMode(null);setBusy(false);}
  }catch(e){setError((e as Error).message);setBusy(false);}}}>
  {mode==='create'&&<><label>Company name <input required maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>
   <p>The new company starts with no transactions, invoices, payments, stock quantities, or balances. Configure its GST, address, bank details, and accounting opening date in Settings.</p>
   <fieldset><legend>Optional copy from {directory.companies.find(c=>c.id===directory.selected)?.name}</legend>
    <label><input type="checkbox" checked={copyCustomers} onChange={e=>setCopyCustomers(e.target.checked)}/> Copy customer profiles and sites</label>
    <label><input type="checkbox" checked={copyItems} onChange={e=>setCopyItems(e.target.checked)}/> Copy items and rental rates</label>
   </fieldset></>}
  <fieldset><legend>Staff with access</legend><p>Owners can access every company. Staff retain their existing module permissions within assigned companies.</p>
   {directory.staff.map(s=><label key={s.id}><input type="checkbox" checked={members.includes(s.id)} onChange={e=>setMembers(e.target.checked?[...members,s.id]:members.filter(id=>id!==s.id))}/>{s.name}</label>)}
   {!directory.staff.length&&<p>No active staff accounts.</p>}
  </fieldset>
  <button type="submit" disabled={busy}>{busy?'Saving…':mode==='create'?'Create company':'Save access'}</button> <button type="button" disabled={busy} onClick={()=>setMode(null)}>Cancel</button>
 </form></section>}
 </div>
 {directory?.selected&&children}
 </>;
}
