'use client';
import CompanyWorkspace,{type Directory} from './company-workspace';
import {useEffect,type ReactNode,type MouseEvent} from 'react';
import {Layers3,LogOut,Users,ArrowLeftRight} from 'lucide-react';
import {can,canManageUsers,type User} from './access';
import './shared.css';
import './workspace.css';
import {usePathname} from 'next/navigation';
export default function SharedShell({user,module,children,directory}:{user:User;module:string;children:ReactNode;directory?:Directory}){
 const pathname=usePathname();
 useEffect(()=>{
  function restored(event:PageTransitionEvent){if(event.persisted)window.location.reload();}
  window.addEventListener('pageshow',restored);
  return()=>window.removeEventListener('pageshow',restored);
 },[]);
 async function signOut(){
  try{
   const result=await fetch('/api/shared/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
   if(!result.ok)throw Error();
   window.location.replace('/login');
  }catch{window.alert('Sign out did not finish. Check your connection and try again.');}
 }
 function capture(e:MouseEvent){const button=(e.target as HTMLElement).closest('button[aria-label="Sign out"]');if(button){e.preventDefault();e.stopPropagation();void signOut();}}
 return <div className={`erp-wrapper${module==='Rental ERP'?' erp-rental-wrapper':''}${pathname==='/rental'?' erp-fixed-sidebar':''}`} onClickCapture={capture}>
  <header className="erp-global-header"><a href="/rental" className="erp-wordmark"><span className="erp-logo-tile">JE</span><span className="erp-brand-name">JYOTI<small>BUSINESS WORKSPACE</small></span></a><nav className="erp-module-tabs" aria-label="Modules"><a href="/rental" className={pathname==='/rental'?'active':''}>Rental desk</a>{can(user,'accounts')&&<a href="/rental/accounting" className={pathname.includes('/accounting')?'active':''}>Accounts & vouchers</a>}</nav><div className="erp-header-actions"><span className="erp-user"><span className="erp-user-dot"/>{user.name}<small>{user.role==='OWNER'?'Owner':'Team'}</small></span>{canManageUsers(user)&&<a href="/users" className="erp-team-link"><Users size={15}/>Users & Permissions</a>}<button onClick={signOut} title="Sign out"><LogOut size={15}/><span>Sign out</span></button></div></header>
  <CompanyWorkspace user={user} initialDirectory={directory}>{children}</CompanyWorkspace>
 </div>;
}
