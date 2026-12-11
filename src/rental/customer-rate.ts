import type {PoolClient} from 'pg';
export async function customerRate(db:PoolClient,customer:string,item:string,date:string){
 const saved=(await db.query("SELECT rental_rate FROM movements WHERE customer_id=$1 AND item_id=$2 AND type='DISPATCH' AND rental_rate IS NOT NULL AND NOT rate_pending AND date<=$3 ORDER BY date DESC,created_at DESC,id DESC LIMIT 1",[customer,item,date])).rows[0];
 if(saved)return saved.rental_rate as string;
 return (await db.query('SELECT rate FROM rates WHERE item_id=$1 AND effective_from<=$2 ORDER BY effective_from DESC LIMIT 1',[item,date])).rows[0]?.rate as string|undefined;
}
