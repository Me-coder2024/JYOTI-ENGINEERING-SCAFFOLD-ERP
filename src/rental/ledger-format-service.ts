import {pool,transaction} from '@/lib/db';
import {AccessError,demand,type User} from '@/shared/access';
import {defaultFormat,validateFormat,type LedgerModule} from './ledger-formats';
import {challanFormatSchema,defaultChallanFormat} from './challan-format';
export async function loadFormats(){
 const [formats,company]=await Promise.all([pool.query('SELECT module,settings FROM rental_export_formats'),pool.query('SELECT name,use_default_branding FROM company WHERE id=1')]);
 const rows=formats.rows;
 const defaults=(module:LedgerModule)=>({...defaultFormat(module),...(company.rows[0]?.use_default_branding===false?{heading:company.rows[0].name}:{})});
 return {material:rows.find(r=>r.module==='material')?.settings||defaults('material'),party:rows.find(r=>r.module==='party')?.settings||defaults('party'),challan:rows.find(r=>r.module==='challan')?.settings||defaultChallanFormat()};
}
export async function saveFormat(user:User,input:any){
 demand(user,'settings','edit');
 if(!['material','party','challan'].includes(input?.module))throw new AccessError('Choose an export format.');
 const module=input.module as LedgerModule|'challan';
 let settings;try{settings=module==='challan'?challanFormatSchema.parse(input.settings):validateFormat(module,input.settings);}catch(e){throw new AccessError((e as Error).message);}
 return transaction(async db=>{
  const before=(await db.query('SELECT settings FROM rental_export_formats WHERE module=$1',[module])).rows[0]?.settings||(module==='challan'?defaultChallanFormat():defaultFormat(module));
  await db.query('INSERT INTO rental_export_formats(module,settings,updated_by) VALUES($1,$2,$3) ON CONFLICT(module) DO UPDATE SET settings=$2,updated_by=$3,updated_at=now()',[module,JSON.stringify(settings),user.id]);
  await db.query('INSERT INTO erp_audit(user_id,action,entity_id,details) VALUES($1,$2,$3,$4)',[user.id,'LEDGER_FORMAT_SAVE',module,JSON.stringify({before,after:settings})]);
  return {ok:true};
 });
}
