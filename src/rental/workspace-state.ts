import {readSnapshot} from '@/lib/db';
import {balanceAt,timelines,today} from '@/lib/engine';
import {AccessError,can,type Module,type User} from '@/shared/access';
import {filterState} from '@/shared/request-access';
import {paymentRowsSql,withPayments} from './payments';

const currentDay = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date";
const statsSql = `WITH stock AS (
 SELECT customer_id,item_id,SUM(CASE WHEN type='DISPATCH' THEN quantity ELSE -quantity END) AS physical
 FROM movements WHERE date <= ${currentDay} GROUP BY customer_id,item_id
), receipts AS (
 SELECT invoice_id,SUM(total) AS paid FROM (${paymentRowsSql}) p GROUP BY invoice_id
)
SELECT COALESCE(SUM(s.physical),0) AS quantity,
       COALESCE(SUM(s.physical*i.material_value),0) AS on_hire,
       COUNT(DISTINCT s.customer_id) FILTER (WHERE s.physical>0) AS active,
       (SELECT COALESCE(SUM(quantity),0) FROM return_allocations
         WHERE return_date<=${currentDay} AND billing_date>${currentDay}) AS committed,
       (SELECT COALESCE(SUM(i.grand_total-COALESCE(r.paid,0)),0)
         FROM invoices i LEFT JOIN receipts r ON r.invoice_id=i.id WHERE i.status='FINAL') AS outstanding,
       (SELECT COUNT(*) FROM customers) AS customers, (SELECT COUNT(*) FROM items) AS items,
       (SELECT COUNT(*) FROM movements) AS movements
FROM stock s JOIN items i ON i.id=s.item_id`;

// Match challanKey(), including unnumbered legacy entries. Limit whole documents, never their lines.
const recentSql = `WITH keyed AS (
 SELECT id, row_number() OVER (ORDER BY date DESC,created_at DESC,id DESC) AS position,
 CASE WHEN challan_id IS NOT NULL THEN jsonb_build_array('batch',customer_id,challan_id)
      WHEN btrim(reference)<>'' THEN jsonb_build_array('legacy',customer_id,type,date,btrim(reference),COALESCE(site_name,''))
      ELSE jsonb_build_array('entry',id) END AS document
 FROM movements
), latest AS (SELECT document FROM keyed GROUP BY document ORDER BY MIN(position) LIMIT 5)
SELECT m.id,m.customer_id,m.item_id,m.challan_id,m.type,m.date,m.quantity,m.reference,m.site_name,m.vehicle_no,
       m.revision,m.note,m.damaged_quantity,m.rental_rate,m.rate_pending,c.name AS customer_name,i.name AS item_name
FROM keyed k JOIN latest USING(document) JOIN movements m ON m.id=k.id
JOIN customers c ON c.id=m.customer_id JOIN items i ON i.id=m.item_id ORDER BY k.position DESC`;

export async function gatewaySummary(user:User) {
 const {company,stats,recent}=await readSnapshot({
   company:'SELECT name FROM company WHERE id=1',
   stats:user.role==='OWNER' && user.is_active && statsSql,
   recent:can(user,'challans') && recentSql
 });
 const customers=new Map<string,string>(),items=new Map<string,string>();
 const movements=recent.map(({customer_name,item_name,...m})=>{
   customers.set(m.customer_id,customer_name);
   items.set(m.item_id,item_name);
   return m;
 });
 return {
   today:today(),company:company[0],stats:stats[0] ? Object.fromEntries(Object.entries(stats[0]).map(([key,n])=>[key,Number(n)])) : null,
   customers:Array.from(customers,([id,name])=>({id,name})),items:Array.from(items,([id,name])=>({id,name})),
   movements,balances:[],invoices:[]
 };
}

const financialsSql = `WITH entries AS (
 SELECT entry->>'ledger_id' AS ledger_id,
        (entry->>'debit')::numeric-(entry->>'credit')::numeric AS delta,
        v.type='Receipt' AND reversed.id IS NULL AS receipt
 FROM rental_acc_vouchers v LEFT JOIN rental_acc_vouchers reversed ON reversed.reverses_id=v.id
 CROSS JOIN LATERAL jsonb_array_elements(v.lines) entry
)
SELECT l.customer_id,COALESCE(SUM(e.delta),0)::text AS balance,
       COALESCE(SUM(-e.delta) FILTER (WHERE e.receipt),0)::text AS received
FROM rental_acc_ledgers l LEFT JOIN entries e ON e.ledger_id=l.id::text
WHERE l.customer_id IS NOT NULL GROUP BY l.customer_id`;
const customerSql = `SELECT c.*, l.party_details->>'mailing_name' AS mailing_name,l.party_details->>'country' AS country,
 l.party_details->>'place_of_supply' AS place_of_supply,l.party_details->>'gst_registration' AS gst_registration
 FROM customers c LEFT JOIN rental_acc_ledgers l ON l.customer_id=c.id ORDER BY c.name`;
const invoiceSql = `SELECT snapshot->>'billing_scope' AS billing_scope,COALESCE(snapshot->>'site_name','') AS site_name,
 id,invoice_no,customer_id,period_start,period_end,status,
 CASE WHEN status='DRAFT' THEN round(subtotal+gst_amount,0) ELSE grand_total END AS grand_total,damage_total,generated_at
 FROM invoices WHERE status<>'DELETED' ORDER BY generated_at DESC`;
const quotationSql = `SELECT id,customer_id,date,created_at,(snapshot-'company'-'customer') ||
 jsonb_build_object('customer', jsonb_build_object('name',snapshot#>>'{customer,name}')) AS snapshot
 FROM quotations ORDER BY created_at DESC`;
const balanceSql = `WITH stock AS (
 SELECT customer_id,SUM(CASE WHEN type='DISPATCH' THEN quantity ELSE -quantity END) AS physical
 FROM movements WHERE date<=${currentDay} GROUP BY customer_id
), locked AS (
 SELECT l.customer_id,SUM(a.quantity) AS pending FROM return_allocations a JOIN dispatch_lots l ON l.id=a.lot_id
 WHERE a.return_date<=${currentDay} AND a.billing_date>${currentDay} GROUP BY l.customer_id
)
SELECT s.customer_id,s.physical::float8 AS physical,(s.physical+COALESCE(l.pending,0))::float8 AS billable
FROM stock s LEFT JOIN locked l ON s.customer_id=l.customer_id`;
const sections = ['customers','inventory','challans','material_ledger','invoices','quotations','settings'] as const;
type Section=typeof sections[number];

// The unscoped form is retained for older clients. Avoid fetching unrelated data for each screen.
export async function workspaceState(user:User,section:string|null) {
 if(section==='challan_entry'){
   if(!can(user,'challans','create'))throw new AccessError('Access denied for this section.',403);
   return filterState(user,await loadState('challans',user,true));
 }
 if(section==='gateway') return gatewaySummary(user);
 if(section!==null && !sections.includes(section as Section))throw new AccessError('Unknown workspace section.');
 if(section!==null && !can(user,section as Section) && !can(user,section as Section,'create'))
   throw new AccessError('Access denied for this section.',403);
 return filterState(user,await loadState(section as Section|null,user));
}

export function state() {return loadState(null);}
async function loadState(section:Section|null,user?:User,entryOnly=false) {
 const full=section===null;
 const view=(m:Module)=>!user||can(user,m);
 const form=(m:Module)=>!user||can(user,m,'create')||can(user,m,'edit');
 const selected=(m:Section)=>full||section===m;
 const challans=selected('challans') && (view('challans')||form('challans'));
 const ledger=selected('material_ledger') && (view('material_ledger')||(full&&view('reports')));
 const invoices=selected('invoices') && (view('invoices')||form('invoices'));
 const quotes=selected('quotations') && (view('quotations')||form('quotations'));
 const customers=selected('customers') && view('customers');
 const inventory=selected('inventory') && view('inventory');
 const settings=selected('settings') && view('settings');
 const history=challans&&view('challans') || ledger;
 const allMovements=!entryOnly&&challans&&view('challans')||(!user&&full);
 const lookup=challans||ledger||invoices||quotes||full&&(!user||can(user,'sites')||can(user,'sites','create'));
 const lookupFields=["c.id","c.name","c.sites","l.party_details->>'mailing_name' AS mailing_name"];
 if(invoices&&form('invoices'))lookupFields.push('c.address');
 if(quotes||challans)lookupFields.push('c.locking_days');
 if(challans&&form('challans'))lookupFields.push("EXISTS(SELECT 1 FROM movements m WHERE m.customer_id=c.id AND m.site_name='') AS unassigned");
 const {company,clients,items,rates,movements,bills,quotations,financials,payments,balances,customerRates,deliverySites}=await readSnapshot({
   company:settings?'SELECT * FROM company WHERE id=1':invoices||quotes?'SELECT name,gst_percent FROM company WHERE id=1':'SELECT name FROM company WHERE id=1',
   clients:customers?customerSql:lookup&&`SELECT ${lookupFields.join(',')} FROM customers c
     LEFT JOIN rental_acc_ledgers l ON l.customer_id=c.id ORDER BY c.name`,
   items:inventory?'SELECT * FROM items ORDER BY name':quotes&&form('quotations')?'SELECT id,name,weight,material_value,active FROM items ORDER BY name':
    challans?'SELECT id,name,active FROM items ORDER BY name':ledger&&'SELECT id,name FROM items ORDER BY name',
   rates:(inventory||challans&&form('challans')||quotes&&form('quotations'))&&'SELECT item_id,effective_from,rate FROM rates ORDER BY effective_from',
   movements:allMovements&&!full?
     `SELECT id,challan_id,customer_id,item_id,type,date,quantity,damaged_quantity,rental_rate,rate_pending,
       stock_type,revision,site_name,reference,vehicle_no,note,contact_phone,delivery_site
      FROM movements ORDER BY date,created_at,id`:allMovements?'SELECT * FROM movements ORDER BY date,created_at,id':ledger&&
     'SELECT id,customer_id,item_id,date,type,quantity,reference,site_name,created_at,lock_until FROM movements ORDER BY date,created_at,id',
   bills:invoices&&view('invoices')&&invoiceSql,
   quotations:quotes&&view('quotations')&&quotationSql,
   payments:invoices&&view('invoices')&&paymentRowsSql,
   financials:full&&view('accounts')&&financialsSql,
   balances:customers&&!full&&historyAllowed(user)&&balanceSql,
   customerRates:challans&&form('challans')&&!allMovements&&`SELECT DISTINCT ON (customer_id,item_id,date)
     customer_id,item_id,date,rental_rate FROM movements WHERE type='DISPATCH' AND rental_rate IS NOT NULL AND NOT rate_pending
     ORDER BY customer_id,item_id,date,created_at DESC,id DESC`,
   deliverySites:invoices&&form('invoices')&&`SELECT DISTINCT ON (customer_id,site_name) customer_id,site_name,delivery_site FROM movements
     WHERE type='DISPATCH' AND btrim(delivery_site)<>'' ORDER BY customer_id,site_name,date DESC,created_at DESC,id DESC`
 });
 const current=today();
 if(full&&history) {
   const grouped=new Map<string,any[]>();
   for(const m of movements){
     const key=m.customer_id+':'+m.item_id,group=grouped.get(key)||[];
     group.push({...m,created_at:m.created_at.toISOString()});
     grouped.set(key,group);
   }
   for(const ms of grouped.values()){
     const first=ms[0],t=timelines(ms,current);
     balances.push({customer_id:first.customer_id,item_id:first.item_id,physical:balanceAt(t.physical,current),billable:balanceAt(t.billable,current),
       pending:t.allocations.filter(a=>a.return_date<=current&&a.billing_date>current),last_movement:ms.at(-1).date});
   }
 }
 if(full&&allMovements&&form('challans')) {
   for(const m of movements)if(m.type==='DISPATCH'&&m.rental_rate!=null&&!m.rate_pending)
     customerRates.push({customer_id:m.customer_id,item_id:m.item_id,date:m.date,rental_rate:m.rental_rate});
 }
 return {company:company[0],customers:clients,items,rates,movements,balances,customer_rates:customerRates,
   company_financials:financials,delivery_sites:deliverySites,invoices:withPayments(bills,payments),quotations,today:current};
}
function historyAllowed(user?:User){
 return !user||can(user,'challans')||can(user,'material_ledger')||can(user,'reports');
}
