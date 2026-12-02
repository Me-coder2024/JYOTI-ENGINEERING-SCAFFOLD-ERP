import test from 'node:test';
import assert from 'node:assert/strict';
import {discountedTotals} from '../src/rental/invoice-discount';
import {roundInvoice} from '../src/rental/invoice-rounding';
test('fixed discount reduces the taxable amount before GST and rounding',()=>{
 assert.deepEqual(roundInvoice(discountedTotals('100.28',18,10)),{subtotal:'90.28',gst_amount:'16.25',grand_total:'107.00',round_off:'0.47'});
 assert.deepEqual(discountedTotals('100.28',18,0),{subtotal:'100.28',gst_amount:'18.05',grand_total:'118.33'});
 assert.deepEqual(discountedTotals('100.28',18,100.28),{subtotal:'0.00',gst_amount:'0.00',grand_total:'0.00'});
 for(const discount of [-1,100.29,1.123])assert.throws(()=>discountedTotals('100.28',18,discount),/discount|Discount/);
});
