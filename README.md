# Jyoti rental desk

Scaffolding ERP for rental accounts, dispatch and invoicing.

Dispatch dates and rental periods affect what appears on a scaffolding invoice. Separate migrations introduce dispatch rates, rental accounts and movement revisions. Integration tests cover company boundaries and shifts.

## Repository guide

- [002_dispatch_rates.sql](./db/002_dispatch_rates.sql)
- [004_rental_accounts.sql](./db/004_rental_accounts.sql)
- [rental-shift.integration.ts](./tests/rental-shift.integration.ts)

Use fictional company names and rates for testing. Check a rental that spans a rate change.

[Earlier documentation at the reviewed revision](https://github.com/Me-coder2024/JYOTI-ENGINEERING-SCAFFOLD-ERP/blob/ad63d2d3b423341c7bac3d6cf17530a539ef0985/README.md)
