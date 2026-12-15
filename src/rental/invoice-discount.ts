import {AccessError} from '@/shared/access';
import Decimal from 'decimal.js';

// A fixed invoice discount reduces the taxable base, not the rental line rates.
export function discountedTotals(subtotal:string,gstPercent:string|number,discount:string|number){
 const gross=new Decimal(subtotal),deduction=new Decimal(discount);
 if(!deduction.isFinite()||deduction.isNegative()||deduction.decimalPlaces()>2)throw new AccessError('Enter a discount of zero or more with up to two decimal places.');
 if(deduction.gt(gross))throw new AccessError('Discount cannot exceed the total amount before GST.');
 const taxable=gross.sub(deduction),tax=taxable.mul(gstPercent).div(100).toDecimalPlaces(2,Decimal.ROUND_HALF_UP);
 return {subtotal:taxable.toFixed(2),gst_amount:tax.toFixed(2),grand_total:taxable.add(tax).toFixed(2)};
}
