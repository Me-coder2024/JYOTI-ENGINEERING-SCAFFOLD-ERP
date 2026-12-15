import type {PoolClient} from 'pg';
import type {timelines} from '@/lib/engine';

export type Allocations = ReturnType<typeof timelines>['allocations'];

// The caller validates the entire document under the stock lock. Keep the writes, lot
// updates and allocation rebuild in that same transaction, regardless of line count.
export async function writeChallanRows(db:PoolClient, rows:Record<string,any>[], editing=false) {
 if(!rows.length)return;
 const update=editing?`ON CONFLICT(id) DO UPDATE SET
    date=EXCLUDED.date,quantity=EXCLUDED.quantity,lock_until=EXCLUDED.lock_until,
    damaged_quantity=EXCLUDED.damaged_quantity,note=EXCLUDED.note,rental_rate=EXCLUDED.rental_rate,
    challan_id=EXCLUDED.challan_id,vehicle_no=EXCLUDED.vehicle_no,contact_phone=EXCLUDED.contact_phone,
    delivery_site=EXCLUDED.delivery_site,stock_type=EXCLUDED.stock_type,revision=EXCLUDED.revision,
    rate_pending=EXCLUDED.rate_pending`:'';
 await db.query(`WITH saved AS (
    INSERT INTO movements(id,customer_id,item_id,date,type,quantity,lock_until,damaged_quantity,damage_price,
      note,rental_rate,reference,challan_id,vehicle_no,site_name,contact_phone,delivery_site,stock_type,revision,created_at,rate_pending)
    SELECT id,customer_id,item_id,date,type,quantity,lock_until,damaged_quantity,damage_price,
      note,rental_rate,reference,challan_id,vehicle_no,site_name,contact_phone,delivery_site,stock_type,
      COALESCE(revision,0),created_at,COALESCE(rate_pending,false)
    FROM jsonb_populate_recordset(NULL::movements,$1::jsonb)
    ${update}
    RETURNING id,customer_id,item_id,quantity,date,lock_until,type
   )
   INSERT INTO dispatch_lots(id,customer_id,item_id,original_quantity,dispatch_date,lock_until)
   SELECT id,customer_id,item_id,quantity,date,lock_until FROM saved WHERE type='DISPATCH'
   ON CONFLICT(id) DO UPDATE SET original_quantity=EXCLUDED.original_quantity,
     dispatch_date=EXCLUDED.dispatch_date,lock_until=EXCLUDED.lock_until`,[JSON.stringify(rows)]);
}

export async function clearAllocations(db:PoolClient,customer:string,items:string[]){
 await db.query(`DELETE FROM return_allocations WHERE return_id IN
   (SELECT id FROM movements WHERE customer_id=$1 AND item_id=ANY($2::uuid[]))`,[customer,items]);
}

export async function writeAllocations(db:PoolClient,allocations:Allocations){
 if(!allocations.length)return;
 await db.query(`INSERT INTO return_allocations(return_id,lot_id,quantity,return_date,billing_date)
   SELECT return_id,lot_id,quantity,return_date,billing_date FROM jsonb_to_recordset($1::jsonb)
   AS a(return_id uuid,lot_id uuid,quantity integer,return_date date,billing_date date)`,[JSON.stringify(allocations)]);
}
