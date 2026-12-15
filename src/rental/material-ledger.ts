export type MaterialRow={date:string;type:string;reference:string;quantity:number;item_id:string;id:string;created_at?:string};
export function materialGroups(items:{id:string;name:string}[],movements:MaterialRow[],start:string,end:string,item=''){
 const byItem=new Map<string,MaterialRow[]>();
 for(const m of movements){
   if(m.date>end || item&&m.item_id!==item)continue;
   const rows=byItem.get(m.item_id)||[];
   rows.push(m);byItem.set(m.item_id,rows);
 }
 return items.flatMap(i=>{
   const all=byItem.get(i.id);
   if(!all)return [];
   let opening=0,issued=0,received=0;
   const rows:MaterialRow[]=[];
   for(const m of all){
     const qty=Number(m.quantity);
     if(m.date<start)opening+=m.type==='DISPATCH'?qty:-qty;
     else{
       rows.push(m);
       if(m.type==='DISPATCH')issued+=qty;
       if(m.type==='RETURN')received+=qty;
     }
   }
   if(!rows.length&&!opening)return [];
   rows.sort((a,b)=>a.date.localeCompare(b.date)||String(a.created_at||'').localeCompare(String(b.created_at||''))||a.id.localeCompare(b.id));
   return [{...i,opening,rows,issued,received,pending:opening+issued-received}];
 });
}
